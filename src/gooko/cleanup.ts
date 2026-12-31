// What the server removes by itself once a day: files nobody uses any more, each kind by the rule beside it.
import { contain } from "../contain.ts";
import { pruneEvidence } from "../evidence.ts";
import { runFilesGc } from "../files/gc.ts";
import { type LogFields, log } from "../log.ts";
import { sweepTrash } from "../projects/trash.ts";
import type { Pruned } from "../prune.ts";
import { pruneScratch, type ScratchDeps } from "../scratch.ts";
import { inSlices } from "../slices.ts";
import type { Store } from "../store.ts";

export interface CleanupDeps extends ScratchDeps {
  readonly store: Store;
  readonly trashLedger: string;
}

const LAST = "cleanup:at";
const DAY_MS = 86_400_000;

const megabytes = (bytes: number) => (bytes / 2 ** 20).toFixed(1);
const pruned = ({ files, bytes }: Pruned): LogFields => ({ files, mb: megabytes(bytes) });

/**
 * Cleans up when the last time was a day ago or more, also across restarts; for a timer to call more often than that.
 * Never throws: a part that fails is in the log, the others go on, and the next try is a day later.
 */
export async function cleanUpDaily(deps: CleanupDeps, signal: AbortSignal, now = Date.now()): Promise<void> {
  const { home, store } = deps;
  const part = async (what: string, work: () => LogFields | Promise<LogFields>): Promise<void> => {
    if (signal.aborted) return;
    try {
      log.info("files", `removed ${what}`, await work());
    } catch (error) {
      if (!signal.aborted) log.error("files", `removing ${what} failed`, { error });
    }
  };
  try {
    const last = Number(store.kvGet(LAST) ?? 0);
    // One in the future was written before the clock was put back.
    if (last <= now && now - last < DAY_MS) return;
    store.kvSet(LAST, String(now));
  } catch (error) {
    return log.error("files", "the daily cleanup failed", { error });
  }
  await part("files nothing refers to", async () => {
    const done = await runFilesGc(home, store.files.db, { apply: true, now, signal });
    return { files: done.orphanBlobs, thumbnails: done.removedThumbs, frames: done.removedFrameDirs, mb: megabytes(done.reclaimedBytes) };
  });
  await part("old scratch files", async () => pruned(await pruneScratch(deps, inSlices(signal), now)));
  await part("old evidence of finished tasks", async () => pruned(await pruneEvidence(home, store, inSlices(signal), now)));
  // Says itself what it removes: archiving a task and a start of the server do this too.
  contain("project", "emptying the trash", () => sweepTrash(deps.trashLedger));
}
