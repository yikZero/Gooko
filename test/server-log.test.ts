// The server's log (src/server-log.ts, src/stalls.ts): when each line was, how long the file gets, what a slow moment leaves.
import assert from "node:assert/strict";
import { closeSync, openSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { stampConsole, trimLog } from "../src/server-log.ts";
import { during, watchStalls } from "../src/stalls.ts";
import { scratch, until } from "./helpers.ts";

test("what is printed says when, and keeps an error whole", () => {
  const printed: unknown[][] = [];
  const print = (...args: unknown[]) => void printed.push(args);
  const target = { log: print, info: print, warn: print, error: print };
  stampConsole(target);
  const error = new Error("no");
  target.error("failed:", error);
  const [at, ...rest] = printed[0]!;
  assert.ok(Math.abs(Date.parse(String(at)) - Date.now()) < 60_000);
  assert.deepEqual(rest, ["failed:", error]);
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
  const said: string[] = [];
  t.after(watchStalls((line) => said.push(line), 300));
  const block = (ms: number) => {
    const until = performance.now() + ms;
    while (performance.now() < until);
  };
  await new Promise((done) => setTimeout(done, 500));
  assert.deepEqual(said, []);
  during("request conversations.search", () => block(600));
  await until(() => said.length > 0, "the report");
  assert.match(said[0]!, /blocked .* for up to \d{3,} ms \(request conversations\.search\)/);
});
