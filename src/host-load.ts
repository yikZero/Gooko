// Whether this computer has more work than it can carry, asked before one more build or test run starts (src/jobs/room.ts).
// The load average alone does not say so: on a Mac it also counts threads that wait at background priority and hold
// nobody up. So it counts only while the CPUs have next to nothing idle; memory by what the system itself says of it.
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { availableParallelism, cpus, loadavg } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** Threads running or waiting for a CPU, for each core: a build that uses all of them stays well below. */
export const DEFAULT_MAX_LOAD_PER_CORE = 4;
/** Less of the CPUs' time idle than this: they are taken. */
const BUSY_IDLE_SHARE = 0.1;
const IDLE_SAMPLE_MS = 500;
/** Linux: less of the memory available than this. */
const LOW_MEMORY_SHARE = 0.05;
/** `kern.memorystatus_vm_pressure_level`: 1 normal, 2 warning, 4 critical. A Mac can work at 2 all day. */
const MAC_CRITICAL = 4;

export interface LoadReadings {
  /** The load average of the last minute, for each core. */
  readonly loadPerCore: () => number;
  /** The share of the CPUs' time that is idle now (0 to 1). */
  readonly idleShare: () => Promise<number>;
  /** Whether memory is about to run out. */
  readonly memoryShort: () => Promise<boolean>;
}

async function idleShare(): Promise<number> {
  const read = () => {
    let idle = 0;
    let total = 0;
    for (const { times } of cpus()) {
      idle += times.idle;
      total += times.user + times.nice + times.sys + times.idle + times.irq;
    }
    return { idle, total };
  };
  const before = read();
  await sleep(IDLE_SAMPLE_MS);
  const after = read();
  return after.total > before.total ? (after.idle - before.idle) / (after.total - before.total) : 1;
}

/** `/proc/meminfo`: whether hardly any of the memory is available. */
export function linuxMemoryShort(meminfo: string): boolean {
  const kb = (name: string) => Number(meminfo.match(new RegExp(`^${name}:\\s+(\\d+) kB`, "m"))?.[1] ?? Number.NaN);
  return kb("MemAvailable") / kb("MemTotal") < LOW_MEMORY_SHARE;
}

async function memoryShort(): Promise<boolean> {
  try {
    if (process.platform === "linux") return linuxMemoryShort(await readFile("/proc/meminfo", "utf8"));
    if (process.platform !== "darwin") return false;
    const { stdout } = await execFileAsync("/usr/sbin/sysctl", ["-n", "kern.memorystatus_vm_pressure_level"], { timeout: 1_500 });
    return Number(stdout.trim()) >= MAC_CRITICAL;
  } catch {
    return false;
  }
}

const HOST: LoadReadings = { loadPerCore: () => (loadavg()[0] ?? 0) / availableParallelism(), idleShare, memoryShort };

export async function hostOverloaded(maxLoadPerCore = DEFAULT_MAX_LOAD_PER_CORE, read: LoadReadings = HOST): Promise<boolean> {
  if (read.loadPerCore() >= maxLoadPerCore && (await read.idleShare()) < BUSY_IDLE_SHARE) return true;
  return read.memoryShort();
}
