#!/usr/bin/env node
// One heavy command at a time on a Mac: several tasks' agents work on one computer, and their full test runs and iOS
// builds started together leave each other, and everything else that runs there, without a processor.
//   node scripts/turn.mjs <command> [argument ...]     waits for its turn, first come first served, then runs it
// Elsewhere it only runs the command.
//
// Two things, kept apart. That never two run is a kernel lock (src/lock.ts): whoever has it gives it up by ending,
// however it ends. Who is next is a folder beside it with a ticket for each that waits. A ticket counts while its owner
// keeps writing it, so one whose owner was killed, hangs or went with a restart of the Mac holds up nobody, and all it
// can get wrong is the order. A checkout from before the tickets takes the same lock without one: it may go first, but
// never runs beside another.
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { constants, userInfo } from "node:os";
import { basename, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { tryLock } from "../src/lock.ts";

/** The account's own folder, whatever `HOME` and `TMPDIR` a task has: the same file for all of them. */
const LOCK = join(userInfo().homedir, "Library", "Caches", "gooko", "heavy-checks.lock");
/** Set for the command: what it runs in turn itself has the turn already. */
const HAS_TURN = "GOOKO_HAS_TURN";
/** Names a file to which a command's wait for its turn is added, in milliseconds, a line for each: for who times it from outside. */
export const WAITS_FILE = "GOOKO_TURN_WAITS";
const LOOK_AGAIN_MS = 1_000;
/** A ticket not written for this long is nobody's. */
const TICKET_LASTS_MS = 5_000;
/** How often one that waits for the same command says so again. */
const SAY_AGAIN_MS = 60_000;

const lineOf = (lock) => `${lock}-line`;

/** The tickets that count, the oldest first. Those that do not are removed: an owner that only was slow writes its own again. */
function tickets(line) {
  const names = existsSync(line) ? readdirSync(line).filter((name) => /^\d+-\d+$/.test(name)) : [];
  return names.sort().filter((name) => {
    const written = statSync(join(line, name), { throwIfNoEntry: false })?.mtimeMs;
    if (written === undefined) return false;
    // Also one from the future, as after the clock was set back.
    if (Math.abs(Date.now() - written) < TICKET_LASTS_MS) return true;
    rmSync(join(line, name), { force: true });
    return false;
  });
}

/** What `command` prints, or nothing: a name for a message is not worth failing or waiting for. */
function ask(command, ...args) {
  try {
    return execFileSync(command, args, { encoding: "utf8", timeout: 2_000, stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

/** The checkout `folder` is in, by its last two names: worktrees of several tasks differ in the one before the last. In none, the folder. */
function checkout(folder) {
  let root = folder;
  while (root !== dirname(root) && !existsSync(join(root, ".git"))) root = dirname(root);
  return root === dirname(root) ? { root: folder, name: folder } : { root, name: `${basename(dirname(root))}/${basename(root)}` };
}

/** The process that took the lock last and when, which is when the file was written. */
function taker(lock) {
  const taken = statSync(lock, { throwIfNoEntry: false })?.mtimeMs;
  return taken === undefined ? { pid: "", taken: 0 } : { pid: readFileSync(lock, "utf8").trim(), taken };
}

/** Who has the lock, what it runs and for how long. From its process, so also of a checkout from before this was said. */
function holder(lock) {
  const { pid, taken } = taker(lock);
  const command = ask("ps", "-o", "command=", "-p", pid).match(/turn\.mjs\s+(.*)/)?.[1];
  const folder = ask("lsof", "-a", "-d", "cwd", "-p", pid, "-Fn").match(/^n(.*)$/m)?.[1];
  if (!command || !folder) return "another task";
  const { root, name } = checkout(folder);
  const short = command.replaceAll(`${root}/`, "").replaceAll(/--import \S+ /g, "");
  const seconds = Math.max(0, Math.round((Date.now() - taken) / 1000));
  const time = seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min`;
  return `${name}, which has run \`${short.length > 90 ? `${short.slice(0, 90)}…` : short}\` for ${time}`;
}

/** What is said to one that waits, behind `ahead` others that wait too. */
const waitingFor = (lock, ahead) => `${holder(lock)}${ahead ? `, with ${ahead} more in line before this one` : ""}`;

/** Who another task's command waits for now, or nothing when it would run at once. */
export function othersTurn(lock = LOCK) {
  if (process.platform !== "darwin" || process.env[HAS_TURN]) return undefined;
  mkdirSync(dirname(lock), { recursive: true });
  const release = tryLock(lock);
  if (!release) return waitingFor(lock, tickets(lineOf(lock)).length);
  // Not to be taken for the one that has the turn.
  writeFileSync(lock, "");
  release();
  return undefined;
}

/** Waits in line for the lock; the function that gives it up. */
async function takeTurn(lock) {
  const line = lineOf(lock);
  const ticket = `${Date.now()}-${process.pid}`;
  let said;
  for (;;) {
    mkdirSync(line, { recursive: true });
    writeFileSync(join(line, ticket), "waits");
    const ahead = tickets(line).filter((name) => name < ticket).length;
    const release = ahead === 0 ? tryLock(lock) : undefined;
    if (release) {
      rmSync(join(line, ticket), { force: true });
      return release;
    }
    const whom = `${taker(lock).pid} ${ahead}`;
    if (said?.whom !== whom || Date.now() - said.at > SAY_AGAIN_MS) {
      said = { whom, at: Date.now() };
      console.error(`Waiting for ${waitingFor(lock, ahead)}. Test runs and iOS builds go one at a time on this Mac.`);
    }
    await sleep(LOOK_AGAIN_MS);
  }
}

/** Runs the command once it is its turn; what it exits with. */
export async function inTurn([command, ...args], lock = LOCK) {
  const asked = Date.now();
  const release = process.platform === "darwin" && !process.env[HAS_TURN] ? await takeTurn(lock) : undefined;
  const waited = Date.now() - asked;
  try {
    if (release && process.env[WAITS_FILE]) appendFileSync(process.env[WAITS_FILE], `${waited}\n`);
    if (waited >= LOOK_AGAIN_MS) console.error(`Its turn, after ${Math.round(waited / 1000)} s in line.`);
    return await new Promise((resolve, reject) => {
      // The turn is held until the command has ended, also when only this process is told to stop. From before the
      // command starts: one told in between would end at once, and leave the command running without a turn.
      for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => child.kill(signal));
      const child = spawn(command, args, { stdio: "inherit", env: { ...process.env, [HAS_TURN]: "1", [WAITS_FILE]: undefined } });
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
