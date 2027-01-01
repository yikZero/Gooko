// grep in a folder with files that may not be read (src/agent/grep.ts), with the real ripgrep: the one on PATH, else the
// one Pi downloads.
import assert from "node:assert/strict";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { DEFAULT_MAX_BYTES } from "@earendil-works/pi-coding-agent";
import { createGrepTool } from "../src/agent/grep.ts";
import { agentLab } from "./fixtures/agent-lab.ts";
import { scratch } from "./helpers.ts";

// Where Pi keeps the ripgrep it downloads, instead of the folder of whoever runs this.
process.env.PI_CODING_AGENT_DIR = scratch("pi");

const asRoot = { skip: process.getuid?.() === 0 && "root may read every file" };

/** Files with a needle each, of which the locked ones may not be read. */
function fill(folder: string, open: number, locked: number): string {
  mkdirSync(join(folder, "locked"), { recursive: true });
  for (let n = 0; n < open; n++) writeFileSync(join(folder, `open-${n}.txt`), "before\nneedle\nafter\n");
  for (let n = 0; n < locked; n++) {
    const file = join(folder, "locked", `${n}.txt`);
    writeFileSync(file, "needle\n");
    chmodSync(file, 0);
  }
  return folder;
}

type Input = Parameters<ReturnType<typeof createGrepTool>["execute"]>[1];
async function grep(folder: string, input: Input, signal?: AbortSignal): Promise<string> {
  const { content } = await createGrepTool(folder).execute("g", input, signal, undefined, undefined as never);
  return content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
}
const failure = (searching: Promise<string>) =>
  searching.then(
    (text) => assert.fail(`it answered: ${text.slice(0, 200)}`),
    (error: Error) => error.message,
  );

test("the model gets what was found beside a file that may not be read, and hears of that file", asRoot, async () => {
  const lab = await agentLab({ replies: [{ calls: [{ id: "g", name: "grep", arguments: { pattern: "needle" } }] }] });
  fill(lab.cwd, 1, 1);
  await lab.send("look").over;
  const result = lab.requests[1]!.at(-1)!;
  assert.ok(result.role === "toolResult" && !result.isError);
  const text = JSON.stringify(result.content);
  assert.match(text, /open-0\.txt:2: needle/);
  assert.match(text, /1 path could not be read.*locked\/0\.txt: Permission denied/);
});

test("thousands of files that may not be read take one line, whether or not something was found", asRoot, async () => {
  const folder = fill(scratch("many"), 1, 3_000);
  const found = await grep(folder, { pattern: "needle" });
  assert.match(found, /^open-0\.txt:2: needle\n\[3000 paths could not be read/);
  const none = await grep(folder, { pattern: "absent" });
  assert.match(none, /^No matches found\n\[3000 paths could not be read/);
  for (const text of [found, none]) assert.ok(text.length < 400, `${text.length} characters`);
});

test("matches are cut at the same size beside files that may not be read", asRoot, async () => {
  const folder = fill(scratch("large"), 0, 1);
  writeFileSync(join(folder, "large.txt"), `needle ${"x".repeat(400)}\n`.repeat(300));
  const text = await grep(folder, { pattern: "needle", limit: 1_000 });
  assert.match(text, /50\.0KB limit reached\]\n\[1 path could not be read/);
  assert.ok(Buffer.byteLength(text) < DEFAULT_MAX_BYTES + 500);
});

test("a search that cannot be made still fails, and says why in a few lines", async () => {
  const folder = fill(scratch("fails"), 1, 1);
  assert.match(await failure(grep(folder, { pattern: "needle(" })), /regex parse error[\s\S]*unclosed group/);
  assert.match(await failure(grep(folder, { pattern: "needle", path: "gone" })), /^Path not found: /);
  const long = await failure(grep(folder, { pattern: `${"needle|".repeat(10_000)}(` }));
  assert.match(long, /regex parse error[\s\S]*unclosed group/);
  assert.ok(long.length < 2_100, `${long.length} characters`);
});

test("a search of nothing but what may not be read fails", asRoot, async () => {
  const folder = fill(scratch("closed"), 0, 1);
  assert.match(await failure(grep(folder, { pattern: "needle", path: "locked/0.txt" })), /Permission denied/);
  // It may be entered, but not listed.
  chmodSync(join(folder, "locked"), 0o100);
  assert.match(await failure(grep(folder, { pattern: "needle", path: "locked" })), /Permission denied/);
  chmodSync(join(folder, "locked"), 0o700);
});

test("the limit, the lines around a match and a stop work as without such files", asRoot, async () => {
  const folder = fill(scratch("same"), 3, 1);
  const limited = await grep(folder, { pattern: "needle", limit: 2, context: 1 });
  assert.equal(limited.match(/:2: needle/g)?.length, 2);
  assert.equal(limited.match(/-1- before/g)?.length, 2);
  assert.match(limited, /2 matches limit reached/);
  const stop = new AbortController();
  // As soon as ripgrep runs.
  const onStart = () => queueMicrotask(() => stop.abort());
  subscribe("child_process", onStart);
  try {
    assert.equal(await failure(grep(folder, { pattern: "needle" }, stop.signal)), "Operation aborted");
  } finally {
    unsubscribe("child_process", onStart);
  }
});

test("searches at the same time each speak of their own files", asRoot, async () => {
  const [some, none] = [fill(scratch("some"), 1, 2), fill(scratch("none"), 1, 0)];
  const [first, second] = await Promise.all([grep(some, { pattern: "needle" }), grep(none, { pattern: "needle" })]);
  assert.match(first, /2 paths could not be read/);
  assert.equal(second, "open-0.txt:2: needle");
});
