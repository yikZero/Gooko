// The server's log (src/log.ts, src/server-log.ts, src/stalls.ts): what a line looks like, how long the file gets, what a slow moment leaves.
import assert from "node:assert/strict";
import { closeSync, openSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { logLine, problemLines } from "../src/log.ts";
import { trimLog } from "../src/server-log.ts";
import { during, watchStalls } from "../src/stalls.ts";
import { scratch, until } from "./helpers.ts";

const AT = new Date("2026-12-30T03:01:52.000Z");

test("a line can be searched by its level, its part and its values, whatever they hold", () => {
  assert.equal(
    logLine(
      "WARN",
      "pr-follow",
      "could not read a PR",
      { conversation: "c_1", pr: "https://github.com/acme/app/pull/12", error: "timed out\nafter 5 s", at: undefined },
      AT,
    ),
    '2026-12-30T03:01:52.000Z WARN pr-follow: could not read a PR conversation=c_1 pr=https://github.com/acme/app/pull/12 error="timed out\\nafter 5 s"',
  );
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  assert.match(logLine("ERROR", "server", "odd", { error: circular, none: null, empty: "" }, AT), / error="[^"]+" none=null empty=""$/);
});

test("an error keeps its stack, in lines that nobody takes for events of their own", () => {
  const [first, ...more] = logLine("ERROR", "agent", "said\ntwo lines", { error: new Error("no store", { cause: new Error("disk is full") }) }, AT).split("\n");
  assert.equal(first, '2026-12-30T03:01:52.000Z ERROR agent: said error="no store"');
  assert.ok(more.length > 3 && more.every((line) => line.startsWith("    ")));
  assert.match(more.join("\n"), /two lines[\s\S]*server-log\.test[\s\S]*disk is full/);
});

test("what a failed command printed is not in the log: it can hold a secret", () => {
  const failed = Object.assign(new Error("Command failed: git merge"), { code: 3, cmd: "git -c token=s3cret", stdout: "s3cret", stderr: "s3cret" });
  const line = logLine("ERROR", "request", "failed", { error: new Error("Syncing failed", { cause: failed }) }, AT);
  assert.match(line, /Syncing failed[\s\S]*caused by Error: Command failed: git merge[\s\S]*with code=3/);
  assert.doesNotMatch(line, /s3cret/);
});

test("the problems of a log are its warnings and errors whole, the server's start and end, and what Node printed as it died", () => {
  const at = AT.toISOString();
  const kept = [
    `${at} INFO server: started version=1.0.0`,
    `${at} WARN stall: the main thread was blocked times=1`,
    `${at} ERROR agent: ended error="no"`,
    "    Error: no",
    "        at x (file.ts:1:1)",
    "FATAL ERROR: Reached heap limit",
  ];
  const left = [`${at} INFO session: a turn settled reason=error`, "    failed is only a word here", `${at} listening`, ""];
  assert.deepEqual(problemLines([...kept.slice(0, 2), ...left, ...kept.slice(2)]), kept);
});

test("a log that grew too long keeps its newest whole lines, and its writer goes on after them", () => {
  const file = join(scratch("log"), "gooko.log");
  const lines = Array.from({ length: 100 }, (_, i) => `line ${i} \u597d`);
  writeFileSync(file, `${lines.join("\n")}\n`);
  // As launchd and systemd open it.
  const writer = openSync(file, "a");
  assert.equal(trimLog(file, 100_000, 50), false);
  assert.equal(readFileSync(file, "utf8").split("\n").length, 101);
  assert.equal(trimLog(file, 1000, 45), true);
  writeSync(writer, "next\n");
  closeSync(writer);
  assert.deepEqual(readFileSync(file, "utf8").split("\n"), [...lines.slice(-3), "next", ""]);
});

test("a blocked main thread is reported with what blocked it, and an idle one is not", async (t) => {
  const said: { readonly ms: number; readonly by: string }[] = [];
  t.after(watchStalls((stalls) => said.push(stalls), 300));
  const block = (ms: number) => {
    const until = performance.now() + ms;
    while (performance.now() < until);
  };
  await new Promise((done) => setTimeout(done, 500));
  assert.deepEqual([...said], []);
  during("request conversations.search", () => block(600));
  await until(() => said.length > 0, "the report");
  assert.equal(said[0]!.by, "request conversations.search");
  assert.ok(said[0]!.ms >= 500);
});
