import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { scratch, until } from "./helpers.ts";

const TURN = fileURLToPath(new URL("../scripts/turn.mjs", import.meta.url));
const onMac = process.platform === "darwin";

/** A task that runs `script` in turn. */
function task(lock: string, script: string) {
  const code = `import(${JSON.stringify(TURN)}).then(async (m) => { process.exitCode = await m.inTurn(["/bin/sh", "-c", ${JSON.stringify(script)}], ${JSON.stringify(lock)}); });`;
  const { GOOKO_HAS_TURN: _, ...env } = process.env;
  const child = spawn(process.execPath, ["-e", code], { stdio: "ignore", env });
  return { child, ended: new Promise<number | null>((resolve) => child.on("exit", resolve)) };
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
