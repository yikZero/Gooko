// What ends the server's process (src/shut-down.ts): in order, whatever began it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

const MODULE = new URL("../src/shut-down.ts", import.meta.url).href;

/** A process that runs `then` once it is set up to end in order. */
function run(then: string, { stop = 'console.log("stopped")', withinMs = 10_000 } = {}) {
  const script = `import { endInOrder } from ${JSON.stringify(MODULE)};
    setInterval(() => {}, 1000);
    endInOrder(async (byError) => { ${stop} }, ${withinMs});
    ${then}`;
  const { status, stdout, stderr } = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 30_000 });
  return { status, stdout, stderr };
}

test("an error nothing caught lets the running turns finish once, then ends the process as failed", () => {
  const { status, stdout, stderr } = run('setTimeout(() => { throw new Error("first") }); setTimeout(() => { throw new Error("second") });', {
    stop: 'await new Promise((done) => setTimeout(done, 200)); console.log("stopped", byError)',
  });
  assert.equal(status, 1);
  assert.equal(stdout, "stopped true\n");
  assert.match(stderr, /first[\s\S]*second/);
});

test("a signal ends it as done", () => {
  const { status, stdout } = run('process.kill(process.pid, "SIGTERM")');
  assert.equal(status, 0);
  assert.match(stdout, /stopped/);
});

test("it ends also when stopping fails or never returns, so that a new server can start", () => {
  const crash = 'setTimeout(() => { throw new Error("bug") });';
  assert.equal(run(crash, { stop: 'throw new Error("no store")' }).status, 1);
  assert.equal(run(crash, { stop: "await new Promise(() => {})", withinMs: 200 }).status, 1);
});
