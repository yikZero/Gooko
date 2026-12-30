#!/usr/bin/env node
// One heavy command at a time on a Mac: several tasks' agents work on one computer, and their full test runs and iOS
// builds started together leave each other, and everything else that runs there, without a processor.
//   node scripts/turn.mjs <command> [argument ...]     waits until no other is running, then runs it
// A kernel lock (src/lock.ts): whoever has it gives it up by ending, however it ends. Elsewhere it only runs the command.
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { constants, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { tryLock } from "../src/lock.ts";

/** The account's own folder, whatever `HOME` and `TMPDIR` a task has: the same file for all of them. */
const LOCK = join(userInfo().homedir, "Library", "Caches", "gooko", "heavy-checks.lock");
/** Set for the command: what it runs in turn itself has the turn already. */
const HAS_TURN = "GOOKO_HAS_TURN";
const LOOK_AGAIN_MS = 1_000;

/** Whether another task's command has the turn now. */
export function othersTurn(lock = LOCK) {
  if (process.platform !== "darwin" || process.env[HAS_TURN]) return false;
  mkdirSync(dirname(lock), { recursive: true });
  const release = tryLock(lock);
  release?.();
  return !release;
}

/** Runs the command once it is its turn; what it exits with. */
export async function inTurn([command, ...args], lock = LOCK) {
  let release;
  if (process.platform === "darwin" && !process.env[HAS_TURN]) {
    mkdirSync(dirname(lock), { recursive: true });
    release = tryLock(lock);
    if (!release) console.error("Waiting: another task on this Mac runs its tests or an iOS build, one at a time.");
    while (!release) {
      await sleep(LOOK_AGAIN_MS);
      release = tryLock(lock);
    }
  }
  try {
    return await new Promise((resolve, reject) => {
      const child = spawn(command, args, { stdio: "inherit", env: { ...process.env, [HAS_TURN]: "1" } });
      // The turn is held until the command has ended, also when only this process is told to stop.
      for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => child.kill(signal));
      child.on("error", reject);
      child.on("exit", (code, signal) => resolve(code ?? 128 + constants.signals[signal]));
    });
  } finally {
    release?.();
  }
}

if (import.meta.main) {
  if (process.argv.length < 3) {
    console.error("usage: node scripts/turn.mjs <command> [argument ...]");
    process.exit(2);
  }
  process.exitCode = await inTurn(process.argv.slice(2));
}
