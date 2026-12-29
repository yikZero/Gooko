import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { scratch } from "./helpers.ts";

const { runSteps }: { runSteps(steps: { name: string; command: string }[], options: { say: (text: string) => void }): boolean } = await import(
  new URL("../scripts/checks.mjs", import.meta.url).href
);
// The run these tests are in may be one that prints everything.
for (const name of ["GITHUB_ACTIONS", "GOOKO_CHECKS_VERBOSE"]) delete process.env[name];

const dir = scratch("checks");
const NOISE = 'console.error("Error: database or disk is full");';
/** On files of these tests. Without the variable by which Node would take it for a part of the run it is in. */
function run(...sources: string[]): { passed: boolean; said: string } {
  const files = sources.map((source, i) => {
    const file = join(dir, `${i}.test.mjs`);
    writeFileSync(file, `import assert from "node:assert"; import test from "node:test"; ${NOISE}\n${source}\n`);
    return file;
  });
  const said: string[] = [];
  const passed = runSteps([{ name: "tests", command: `env -u NODE_TEST_CONTEXT node --test ${files.join(" ")}` }], { say: (text) => said.push(text) });
  return { passed, said: said.join("\n") };
}

test("a check that passes is one line, whatever it printed", () => {
  const { passed, said } = run('test("fine", () => {});');
  assert.equal(passed, true);
  assert.match(said, /^✓ tests \(1 passed, \d+s\)$/);
});

test("the tests counted are the run's own, not those of a run a test printed", () => {
  const { said } = run('test("one", () => console.log("ℹ pass 7")); test("two", () => {});');
  assert.match(said, /^✓ tests \(2 passed, /);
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
