import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { letGo, scratch, until, WAITS_FOR_GO } from "./helpers.ts";

const TURN = fileURLToPath(new URL("../scripts/turn.mjs", import.meta.url));
const LOCK = fileURLToPath(new URL("../src/lock.ts", import.meta.url));
const onMac = process.platform === "darwin";

function run(code: string, script: string, cwd?: string) {
  const { GOOKO_HAS_TURN: _, ...env } = process.env;
  // What is after the code is how `ps` shows `node scripts/turn.mjs <command>`.
  const child = spawn(process.execPath, ["-e", code, "scripts/turn.mjs", script], { stdio: ["ignore", "ignore", "pipe"], env, cwd });
  const said = { text: "" };
  child.stderr.on("data", (chunk) => (said.text += chunk));
  return { child: child as ChildProcess, said, ended: new Promise<number | null>((resolve) => child.on("exit", resolve)) };
}

/** A task that runs `script` in turn, once it has done what `before` says. */
const task = (lock: string, script: string, cwd?: string, before = "") =>
  run(
    `${before}import(${JSON.stringify(TURN)}).then(async (m) => { process.exitCode = await m.inTurn(["/bin/sh", "-c", ${JSON.stringify(script)}], ${JSON.stringify(lock)}); });`,
    script,
    cwd,
  );

/** One of a checkout from before there was a line: it looks every second whether the lock is free. */
const olderTask = (lock: string, script: string) =>
  run(
    `import(${JSON.stringify(LOCK)}).then(async (m) => {
      let release;
      while (!(release = m.tryLock(${JSON.stringify(lock)}))) await new Promise((resolve) => setTimeout(resolve, 1000));
      require("node:child_process").spawnSync("/bin/sh", ["-c", ${JSON.stringify(script)}]);
      release();
    });`,
    script,
  );

/** A lock that a task has until `letGo(dir)`, and a log of what ran. */
async function taken() {
  const dir = scratch("turn");
  const [lock, log] = [join(dir, "turn.lock"), join(dir, "log")];
  writeFileSync(log, "");
  const first = task(lock, `cd ${dir}; echo first >> log; ${WAITS_FOR_GO}`);
  await until(() => readFileSync(log, "utf8") === "first\n");
  const line = `${lock}-line`;
  /** Starts one that waits, and returns once it is in line. */
  const waits = async (name: string) => {
    const before = readdirSync(line).length;
    const one = task(lock, `echo ${name} >> ${log}`);
    await until(() => readdirSync(line).length > before);
    return one;
  };
  return { dir, lock, log, line, first, waits };
}

test("commands of several tasks never run at the same time, and each keeps its exit code", { skip: !onMac }, async () => {
  const dir = scratch("turn");
  const [lock, log] = [join(dir, "turn.lock"), join(dir, "log")];
  writeFileSync(log, "");
  const script = (code: number) => `echo start >> ${log}; sleep 0.3; echo end >> ${log}; exit ${code}`;
  assert.deepEqual(await Promise.all([0, 3, 0].map((code) => task(lock, script(code)).ended)), [0, 3, 0]);
  assert.equal(readFileSync(log, "utf8"), "start\nend\n".repeat(3));
});

test("a task told to stop gives up its turn only once its command has ended", { skip: !onMac }, async () => {
  const dir = scratch("turn");
  const [lock, log] = [join(dir, "turn.lock"), join(dir, "log")];
  writeFileSync(log, "");
  const first = task(lock, `trap 'sleep 0.5; echo end >> ${log}; exit 0' TERM; echo start >> ${log}; while :; do sleep 0.1; done`);
  await until(() => readFileSync(log, "utf8") === "start\n");
  const second = task(lock, `echo next >> ${log}`);
  first.child.kill("SIGTERM");
  await Promise.all([first.ended, second.ended]);
  assert.equal(readFileSync(log, "utf8"), "start\nend\nnext\n");
});

test("a task told to stop just as its command starts gives up its turn only once that has ended", { skip: !onMac }, async () => {
  const dir = scratch("turn");
  const [lock, log] = [join(dir, "turn.lock"), join(dir, "log")];
  writeFileSync(log, "");
  // The command runs, and the task only goes on once it was told to stop: what a busy Mac makes of no time at all.
  const slowStart = `{
    const childProcess = require("node:child_process");
    const { spawn } = childProcess;
    childProcess.spawn = (...args) => {
      const child = spawn(...args);
      const { existsSync } = require("node:fs");
      for (let i = 0; i < 2000 && !existsSync(${JSON.stringify(join(dir, "go"))}); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      return child;
    };
    require("node:module").syncBuiltinESMExports();
  }`;
  // It ends by itself, should nobody tell it to.
  const first = task(
    lock,
    `trap 'sleep 0.5; echo end >> ${log}; exit 0' TERM; echo start >> ${log}; for i in $(seq 80); do sleep 0.1; done`,
    undefined,
    slowStart,
  );
  await until(() => readFileSync(log, "utf8") === "start\n");
  const second = task(lock, `echo next >> ${log}`);
  first.child.kill("SIGTERM");
  letGo(dir);
  await Promise.all([first.ended, second.ended]);
  assert.equal(readFileSync(log, "utf8"), "start\nend\nnext\n");
});

test("those that wait get their turn in the order they came", { skip: !onMac }, async () => {
  const { dir, log, line, first, waits } = await taken();
  const others = [await waits("a")];
  const [ticket = ""] = readdirSync(line);
  for (const name of ["b", "c", "d"]) others.push(await waits(name));
  // Just after the first of them looked: each of the others looks again before it does.
  const looked = () => statSync(join(line, ticket)).mtimeMs;
  const before = looked();
  await until(() => looked() > before);
  letGo(dir);
  await Promise.all([first, ...others].map((one) => one.ended));
  assert.equal(readFileSync(log, "utf8"), "first\na\nb\nc\nd\n");
});

test("one that was killed, hangs or went with a restart while it waited holds up nobody", { skip: !onMac }, async () => {
  const { dir, log, line, first, waits } = await taken();
  const killed = await waits("killed");
  const hangs = await waits("hangs");
  const next = await waits("next");
  killed.child.kill("SIGKILL");
  hangs.child.kill("SIGSTOP");
  try {
    // Left by a restart, and by one after which the clock was set back.
    for (const [ticket, written] of [
      ["1-1", 1],
      ["2-2", Date.now() / 1000 + 86_400],
    ] as const) {
      writeFileSync(join(line, ticket), "");
      utimesSync(join(line, ticket), written, written);
    }
    letGo(dir);
    await Promise.all([first.ended, next.ended]);
    assert.equal(readFileSync(log, "utf8"), "first\nnext\n");
  } finally {
    hangs.child.kill("SIGCONT");
  }
  // What only hung has not lost its turn.
  await hangs.ended;
  assert.equal(readFileSync(log, "utf8"), "first\nnext\nhangs\n");
  assert.deepEqual(readdirSync(line), []);
});

test("one that is not first waits also where nothing has had a turn yet", { skip: !onMac }, async () => {
  const lock = join(scratch("turn"), "turn.lock");
  mkdirSync(`${lock}-line`);
  writeFileSync(join(`${lock}-line`, "1-1"), "");
  const second = task(lock, "exit 7");
  assert.equal(await second.ended, 7);
  assert.match(second.said.text, /^Waiting for another task, with 1 more in line before this one\./);
});

test("a checkout from before there was a line never runs at the same time as one that has it", { skip: !onMac }, async () => {
  const dir = scratch("turn");
  const [lock, log] = [join(dir, "turn.lock"), join(dir, "log")];
  writeFileSync(log, "");
  const script = `echo start >> ${log}; sleep 0.4; echo end >> ${log}`;
  await Promise.all([olderTask, task, olderTask, task, olderTask].map((start) => start(lock, script).ended));
  assert.equal(readFileSync(log, "utf8"), "start\nend\n".repeat(5));
});

/** One that has the turn in `folder`, and has had it for three minutes. */
async function holderIn(folder: string) {
  const lock = join(scratch("turn"), "turn.lock");
  const first = task(lock, `touch started; ${WAITS_FOR_GO}`, folder);
  await until(() => existsSync(join(folder, "started")));
  // The lock file is as old as the turn.
  utimesSync(lock, Date.now() / 1000 - 200, Date.now() / 1000 - 200);
  return { lock, first };
}

test("one that waits says for whom, what that runs and how many are before it", { skip: !onMac }, async () => {
  const folder = join(scratch("turn"), "fix-login", "app");
  mkdirSync(join(folder, ".git"), { recursive: true });
  const { lock, first } = await holderIn(folder);
  const second = task(lock, "true");
  await until(() => second.said.text.endsWith("\n"));
  const third = task(lock, "true");
  await until(() => third.said.text.endsWith("\n"));
  letGo(folder);
  await Promise.all([first, second, third].map((one) => one.ended));
  const whom = /^Waiting for fix-login\/app, which has run `touch started;.*` for 3 min/;
  assert.match(second.said.text, whom);
  assert.doesNotMatch(second.said.text.slice(0, second.said.text.indexOf("\n")), /in line/);
  assert.match(third.said.text, whom);
  assert.match(third.said.text.slice(0, third.said.text.indexOf("\n")), /with 1 more in line before this one/);
});

test("a turn of a copy that is no checkout is told by its whole folder", { skip: !onMac }, async () => {
  const folder = realpathSync(scratch("copy-of-fix-login"));
  const { lock, first } = await holderIn(folder);
  const second = task(lock, "true");
  await until(() => second.said.text.endsWith("\n"));
  letGo(folder);
  await Promise.all([first.ended, second.ended]);
  assert.ok(second.said.text.startsWith(`Waiting for ${folder}, which has run`), second.said.text);
});
