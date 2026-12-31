import { setImmediate as nextTurn } from "node:timers/promises";

const SLICE_MS = 10;

/**
 * For work that goes through many files or rows on the server's own thread: awaited between two of them, it lets
 * everybody's requests through once the work has gone on for 10 ms, and says whether it did (what was looked up before may
 * no longer hold then). Throws once `signal` aborts.
 */
export function inSlices(signal?: AbortSignal): () => Promise<boolean> {
  let since = performance.now();
  return async () => {
    signal?.throwIfAborted();
    if (performance.now() - since < SLICE_MS) return false;
    await nextTurn();
    signal?.throwIfAborted();
    since = performance.now();
    return true;
  };
}
