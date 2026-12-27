// The only place that signals a process. Each copy of these few lines once had its own fault: a zombie taken for a
// running browser, a process of another user taken for gone, a command stopped while what it had started in a group of
// its own went on. Biome refuses `process.kill` anywhere else (scripts/biome/one-place.grit).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

/** Whether a process (or, given a negative pid, a process group) is still there. */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * The process groups of these commands and of all that descends from them. A command's own group is not all of it: a
 * shell with job control (`set -m`) and Node's `detached` put what they start in groups of their own. Only what still
 * hangs from the command by its parents is found, so ask before signalling anything. The commands are session leaders
 * (`detached`): a descendant's group is always one of theirs.
 */
export function commandGroups(pids: readonly number[]): number[] {
  const groups = new Set(pids);
  let table: number[][];
  try {
    const out = execFileSync("ps", ["-axo", "pid=,ppid=,pgid="], { encoding: "utf8", timeout: 5000 });
    table = out.split("\n").map((line) => line.trim().split(/\s+/).map(Number));
  } catch {
    return [...groups];
  }
  const children = Map.groupBy(table, ([, ppid]) => ppid);
  const seen = new Set(pids);
  for (const parent of seen) {
    for (const [pid, , pgid] of children.get(parent) ?? []) {
      if (!pid || !pgid) continue;
      seen.add(pid);
      groups.add(pgid);
    }
  }
  return [...groups];
}

/** Signals a process group; false when it is gone. */
export function signalGroup(pid: number, signal: NodeJS.Signals): boolean {
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    return false;
  }
}

/**
 * Ends a command and what it started at once. macOS signals the members of a group one by one, and a killed child can
 * wake its shell to start the next part of the command (`a; b`): stopped first, as Pi does.
 */
export function killCommand(pid: number): void {
  if (process.platform === "darwin") signalGroup(pid, "SIGSTOP");
  const groups = commandGroups([pid]);
  if (process.platform === "darwin") for (const group of groups) signalGroup(group, "SIGSTOP");
  for (const group of groups) signalGroup(group, "SIGKILL");
}

/** Groups asked to end that get SIGKILL if they are still there. */
const ending = new Set<number>();

/** Asks a command and what it started to end, and kills what is still there after `graceMs`. */
export function endCommand(pid: number, graceMs: number): void {
  const groups = commandGroups([pid]).filter((group) => signalGroup(group, "SIGTERM"));
  for (const group of groups) ending.add(group);
  setTimeout(() => {
    for (const group of groups) if (ending.delete(group)) signalGroup(group, "SIGKILL");
  }, graceMs).unref();
}

/** Kills what was asked to end and is still there: this process ends, and its timers with it. */
export function killEnding(): void {
  for (const group of ending) signalGroup(group, "SIGKILL");
  ending.clear();
}

/** Signals one process; false when it is gone. */
export function signalProcess(pid: number, signal: NodeJS.Signals): boolean {
  try {
    process.kill(pid, signal);
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether a process runs. A killed browser the driver has not reaped yet is a zombie: signal 0 still reaches it. On
 * macOS cua-driver 0.78.0 left the Chrome it launched unreaped after a kill (2026-12-20), so `ps` is asked there.
 */
export function isRunning(pid: number): boolean {
  if (!isAlive(pid)) return false;
  if (process.platform !== "linux") {
    try {
      return !execFileSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8", timeout: 2_000 })
        .trim()
        .startsWith("Z");
    } catch (error) {
      // ps exits 1 when there is no such process (it ended since the signal); anything else is not known.
      return (error as { status?: unknown }).status !== 1;
    }
  }
  try {
    // /proc/<pid>/stat: "pid (comm) S …", the state after the last ")".
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3) !== "Z";
  } catch {
    return true;
  }
}
