// While the main thread is busy with one thing, nobody's reply moves on. This says in the log when that took long, and
// with what, so that a slow moment can be explained afterwards. Computing and synchronous waits (SQLite, a file, a
// command) both count.
import { performance } from "node:perf_hooks";
import { log } from "./log.ts";

const TICK_MS = 100;
const STALL_MS = 200;
/** One line for all stalls of this long, or an overloaded computer would fill the log with them. */
const REPORT_MS = 10_000;

interface Work {
  readonly what: string;
  readonly ms: number;
}

/** The longest named work since the last tick. */
let longest: Work | undefined;

/** Runs `work` under a name a stall is reported with. Only until its first `await`; the name must hold nothing private. */
export function during<T>(what: string, work: () => T): T {
  const started = performance.now();
  try {
    return work();
  } finally {
    const ms = performance.now() - started;
    if (ms > (longest?.ms ?? 0)) longest = { what, ms };
  }
}

/** The stalls of one line: how many in so many seconds, the longest, and what that one was busy with. */
type Stalls = {
  readonly times: number;
  readonly within: number;
  readonly ms: number;
  readonly by: string;
};

const inLog = (stalls: Stalls) => log.warn("stall", "the main thread was blocked", stalls);

/** Reports stalls until the function it returns is called. */
export function watchStalls(say: (stalls: Stalls) => void = inLog, reportMs = REPORT_MS): () => void {
  let usage = performance.eventLoopUtilization();
  let stalls: Work[] = [];
  const report = () => {
    const worst = stalls.reduce((a, b) => (b.ms > a.ms ? b : a));
    say({ times: stalls.length, within: reportMs / 1000, ms: Math.round(worst.ms), by: worst.what });
    stalls = [];
  };
  const tick = setInterval(() => {
    // More than a tick lasts, so the tick was held up. Not how late it is: a computer that slept makes it late, too.
    const { active } = performance.eventLoopUtilization(usage);
    const named = longest;
    usage = performance.eventLoopUtilization();
    longest = undefined;
    if (active < STALL_MS) return;
    if (stalls.length === 0) setTimeout(report, reportMs).unref();
    // Named work that was short is not what took the time.
    stalls.push({ what: named && named.ms > active / 2 ? named.what : "nothing with a name", ms: active });
  }, TICK_MS).unref();
  return () => clearInterval(tick);
}
