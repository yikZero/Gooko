import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { scratch, until } from "./helpers.ts";

const { runSteps }: { runSteps(steps: { name: string; command: string }[], options: { say: (text: string) => void }): boolean } = await import(
  new URL("../scripts/checks.mjs", import.meta.url).href
);
// The run these tests are in may be one that prints everything.
for (const name of ["GITHUB_ACTIONS", "GOOKO_CHECKS_VERBOSE"]) delete process.env[name];
// By hand, while another task has the turn: nothing here waits for it, and nothing is said of it.
process.env.GOOKO_HAS_TURN = "1";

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

test("a check's time is that of its work, and what it waited for other tasks stands beside it", { skip: process.platform !== "darwin" }, async (t) => {
  const { GOOKO_HAS_TURN: _, ...env } = process.env;
  const lock = join(dir, "turn.lock");
  const script = (name: string, code: string) => {
    const file = join(dir, name);
    writeFileSync(file, `const { inTurn } = await import(${JSON.stringify(new URL("../scripts/turn.mjs", import.meta.url).href)});\n${code}\n`);
    return file;
  };
  const step = script("waits.mjs", `process.exitCode = await inTurn(["true"], ${JSON.stringify(lock)});`);
  // `pnpm verify:changed` runs `pnpm verify`, whose tests wait.
  const inner = script(
    "verify.mjs",
    `const { runSteps } = await import(${JSON.stringify(new URL("../scripts/checks.mjs", import.meta.url).href)});
     runSteps([{ name: "tests", command: ${JSON.stringify(`env -u GOOKO_HAS_TURN node ${step}`)} }]);`,
  );
  // Has the turn until three seconds after the step got in line.
  const holds = `touch ${dir}/held; until ls ${lock}-line | grep -q .; do sleep 0.1; done; sleep 3`;
  const other = spawn(process.execPath, [script("holds.mjs", `await inTurn(["sh", "-c", ${JSON.stringify(holds)}], ${JSON.stringify(lock)});`)], { env });
  const ended = once(other, "exit");
  t.after(() => other.kill("SIGTERM"));
  await until(() => existsSync(join(dir, "held")));
  const said: string[] = [];
  const started = Date.now();
  assert.equal(runSteps([{ name: "verify", command: `node ${inner}` }], { say: (text) => said.push(text) }), true);
  const all = (Date.now() - started) / 1000;
  await ended;
  const [, work, inLine] = /^✓ verify \((\d+)s, after (\d+)s in line\)$/m.exec(said.join("\n")) ?? assert.fail(said.join("\n"));
  assert.ok(Number(inLine) >= 2, said.join("\n"));
  // Together they are the time it took, each rounded.
  assert.ok(Number(work) + Number(inLine) <= all + 1, `${said.join("\n")} of ${all} s`);
});
