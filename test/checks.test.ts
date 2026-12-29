import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { scratch } from "./helpers.ts";

const { runSteps }: { runSteps(steps: { name: string; command: string }[], options: { say: (text: string) => void }): boolean } = await import(
  new URL("../scripts/checks.mjs", import.meta.url).href
);
// The run these tests are in may be one that prints everything, and Node starts no test run inside another.
for (const name of ["GITHUB_ACTIONS", "GOOKO_CHECKS_VERBOSE", "NODE_TEST_CONTEXT"]) delete process.env[name];

const dir = scratch("checks");
const NOISE = 'console.error("Error: database or disk is full");';
function run(...sources: string[]): { passed: boolean; said: string } {
  const files = sources.map((source, i) => {
    const file = join(dir, `${i}.test.mjs`);
    writeFileSync(file, `import assert from "node:assert"; import test from "node:test"; ${NOISE}\n${source}\n`);
    return file;
  });
  const said: string[] = [];
  const passed = runSteps([{ name: "tests", command: `node --test ${files.join(" ")}` }], { say: (text) => said.push(text) });
  return { passed, said: said.join("\n") };
}

test("a check that passes is one line, whatever it printed", () => {
  const { passed, said } = run('test("fine", () => {});');
  assert.equal(passed, true);
  assert.match(said, /^✓ tests \(1 passed, \d+s\)$/);
});

test("a check that fails says what failed and why, without the rest of its output", () => {
  const { passed, said } = run('test("fine", () => {}); test("broken", () => assert.equal(1, 2));');
  assert.equal(passed, false);
  assert.match(said, /✖ broken[\s\S]*1 == 2/);
  assert.doesNotMatch(said, /disk is full|✔ fine/);
});

test("a test file that ends before its tests says why", () => {
  const { passed, said } = run('test("fine", () => {});', 'await import("./gone.mjs");');
  assert.equal(passed, false);
  assert.match(said, /Cannot find module '.*gone\.mjs'/);
});
