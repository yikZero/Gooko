import { setImmediate as nextTurn } from "node:timers/promises";

const SLICE_MS = 10;

/** `inSlices`: a promise only when it lets others through. */
export type Pause = () => Promise<boolean> | boolean;

/**
 * For work that goes through many files or rows on the server's own thread: awaited between two of them, it lets
 * everybody's requests through once the work has gone on for 10 ms, and says whether it did (what was looked up before may
 * no longer hold then). Without a pause it gives no promise, so nobody else came in between. Throws once `signal` aborts.
 */
export function inSlices(signal?: AbortSignal): Pause {
  let since = performance.now();
  const others = async () => {
    await nextTurn();
    signal?.throwIfAborted();
    since = performance.now();
    return true;
  };
  return () => {
    signal?.throwIfAborted();
    return performance.now() - since < SLICE_MS ? false : others();
  };
}
