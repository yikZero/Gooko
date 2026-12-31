// Garbage collection and storage inspection for `~/.gooko/files/` and `files` / `file_refs`.
import { type Dirent, existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { setImmediate as nextTurn } from "node:timers/promises";
import type { GookoHome } from "../home.ts";
import { log } from "../log.ts";
import type { Store } from "../store.ts";
import { blobPath, framesDir, framesRoot, listStoredBlobIds, thumbPath, thumbsRoot } from "./blobs.ts";
import { queryReferencedFileIds } from "./store.ts";
import { FILE_ID_RE } from "./types.ts";

export const DEFAULT_GC_GRACE_MS = 7 * 86_400_000; // 7 days
/** The server runs the sweep between everybody's requests: after this long at a stretch it lets them through. */
const SLICE_MS = 10;

export interface FilesStoreStats {
  readonly dbFiles: number;
  readonly dbRefs: number;
  readonly stagedRefs: number;
  readonly diskBlobs: number;
  readonly diskBlobBytes: number;
  readonly orphanBlobs: number;
  readonly orphanBlobBytes: number;
  readonly thumbsBytes: number;
  readonly framesBytes: number;
}

export interface FilesGcReport {
  readonly apply: boolean;
  readonly graceMs: number;
  readonly cutoff: number;
  readonly expiredStagedRefs: number;
  readonly orphanDbRows: number;
  readonly orphanBlobs: number;
  readonly reclaimedBytes: number;
  readonly removedThumbs: number;
  readonly removedFrameDirs: number;
}

async function dirSizeBytes(dir: string): Promise<number> {
  if (!existsSync(dir)) return 0;
  let total = 0;
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) total += await dirSizeBytes(full);
    else if (entry.isFile()) total += (await stat(full).catch(() => ({ size: 0 }))).size;
  }
  return total;
}

function dirSizeBytesSync(dir: string): number {
  if (!existsSync(dir)) return 0;
  let total = 0;
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const full = join(dir, String(entry.name));
    if (entry.isDirectory()) total += dirSizeBytesSync(full);
    else if (entry.isFile()) {
      try {
        total += statSync(full).size;
      } catch {
        // ignore vanished file
      }
    }
  }
  return total;
}

export async function inspectFilesStore(home: Pick<GookoHome, "root">, db: DatabaseSync): Promise<FilesStoreStats> {
  const dbFiles = (db.prepare("SELECT COUNT(*) AS n FROM files").get() as { n: number } | undefined)?.n ?? 0;
  const dbRefs = (db.prepare("SELECT COUNT(*) AS n FROM file_refs").get() as { n: number } | undefined)?.n ?? 0;
  const stagedRefs = (db.prepare("SELECT COUNT(*) AS n FROM file_refs WHERE entry_id = '__staged__'").get() as { n: number } | undefined)?.n ?? 0;
  const referenced = queryReferencedFileIds(db);
  const blobIds = await listStoredBlobIds(home);
  let diskBlobBytes = 0;
  let orphanBlobs = 0;
  let orphanBlobBytes = 0;
  for (const id of blobIds) {
    const size = (await stat(blobPath(home, id)).catch(() => ({ size: 0 }))).size;
    diskBlobBytes += size;
    if (!referenced.has(id)) {
      orphanBlobs += 1;
      orphanBlobBytes += size;
    }
  }
  const thumbsBytes = await dirSizeBytes(thumbsRoot(home));
  const framesBytes = await dirSizeBytes(framesRoot(home));
  return { dbFiles, dbRefs, stagedRefs, diskBlobs: blobIds.length, diskBlobBytes, orphanBlobs, orphanBlobBytes, thumbsBytes, framesBytes };
}

/** The thumbnails or frame folders under `root`, by the file each was made from. */
async function listDerived(root: string): Promise<{ readonly id: string; readonly path: string }[]> {
  const out: { readonly id: string; readonly path: string }[] = [];
  for (const bucket of await readdir(root).catch(() => [])) {
    if (!/^[0-9a-f]{2}$/.test(bucket)) continue;
    for (const name of await readdir(join(root, bucket)).catch(() => [])) {
      const id = name.replace(/\.(?:jpg|png)$/, "");
      if (FILE_ID_RE.test(id) && id.startsWith(bucket)) out.push({ id, path: join(root, bucket, name) });
    }
  }
  return out;
}

/**
 * Sweeps expired `__staged__` refs (> grace window) and unreferenced orphan blobs/thumbs/frames (> grace window).
 * Runs in dry-run mode unless `options.apply === true`.
 * Uses `BEGIN IMMEDIATE` and synchronous pre-unlink re-checks to avoid live dedup/GC races and DB/disk split-brain.
 * Requests are served between two files; once `signal` aborts it throws, and does not touch the database again.
 */
export async function runFilesGc(
  home: Pick<GookoHome, "root">,
  db: DatabaseSync,
  options?: { readonly apply?: boolean; readonly graceMs?: number; readonly now?: number; readonly signal?: AbortSignal },
): Promise<FilesGcReport> {
  const apply = options?.apply ?? false;
  const graceMs = options?.graceMs ?? DEFAULT_GC_GRACE_MS;
  const now = options?.now ?? Date.now();
  const cutoff = now - graceMs;
  const signal = options?.signal;

  const diskIds = await listStoredBlobIds(home);
  const derived = {
    thumbs: await listDerived(thumbsRoot(home)),
    frames: await listDerived(framesRoot(home)),
  };
  signal?.throwIfAborted();
  const hasRefStmt = db.prepare("SELECT 1 FROM file_refs WHERE file_id = ? LIMIT 1");
  const delFileStmt = db.prepare("DELETE FROM files WHERE id = ? AND created_at < ? AND NOT EXISTS (SELECT 1 FROM file_refs WHERE file_id = files.id)");

  let expiredStagedRefs = 0;
  let orphanDbRows = 0;
  let orphanBlobs = 0;
  let reclaimedBytes = 0;
  let removedThumbs = 0;
  let removedFrameDirs = 0;

  const referenced = new Set<string>();
  const removedThumbPaths = new Set<string>();
  const removedFramePaths = new Set<string>();

  if (apply) db.exec("BEGIN IMMEDIATE");
  try {
    // 1. Expired `__staged__` refs older than cutoff.
    const expiredStagedRows = db.prepare("SELECT id FROM file_refs WHERE entry_id = '__staged__' AND created_at < ?").all(cutoff) as { id: number }[];
    expiredStagedRefs = expiredStagedRows.length;
    const expiredStagedIds = new Set(expiredStagedRows.map((r) => r.id));
    if (apply && expiredStagedRefs > 0) {
      db.prepare("DELETE FROM file_refs WHERE entry_id = '__staged__' AND created_at < ?").run(cutoff);
    }

    // 2. Active referenced file IDs (simulating staged deletion when in dry-run).
    const activeRefs = db.prepare("SELECT id, file_id FROM file_refs WHERE file_id IS NOT NULL AND file_id != ''").all() as { id: number; file_id: string }[];
    for (const row of activeRefs) {
      if (!apply && expiredStagedIds.has(row.id)) continue;
      referenced.add(row.file_id);
    }

    // 3. Unreferenced `files` rows whose BOTH DB `created_at < cutoff` AND disk `mtimeMs < cutoff` (if blob exists).
    const allFileRows = db.prepare("SELECT id, created_at FROM files").all() as { id: string; created_at: number }[];
    for (const row of allFileRows) {
      if (referenced.has(row.id) || row.created_at >= cutoff) continue;
      const p = blobPath(home, row.id);
      if (existsSync(p)) {
        try {
          if (statSync(p).mtimeMs >= cutoff) continue;
        } catch {
          // vanished
        }
      }
      if (apply) {
        const res = delFileStmt.run(row.id, cutoff);
        if (Number(res.changes ?? 0) > 0) orphanDbRows += 1;
      } else {
        orphanDbRows += 1;
      }
    }

    if (apply) db.exec("COMMIT");
  } catch (error) {
    if (apply) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // ignore rollback error
      }
    }
    throw error;
  }

  let since = performance.now();
  const letOthersIn = async () => {
    if (performance.now() - since < SLICE_MS) return;
    await nextTurn();
    signal?.throwIfAborted();
    since = performance.now();
  };

  // 4. Sweep of unreferenced disk blobs (+ their thumbs/frames) with no awaits between check and unlink.
  for (const id of diskIds) {
    if (referenced.has(id)) continue;
    await letOthersIn();
    const p = blobPath(home, id);
    let st: ReturnType<typeof statSync>;
    try {
      st = statSync(p);
    } catch {
      continue;
    }
    if (st.mtimeMs >= cutoff) continue;
    // Live synchronous re-check against DB right before unlink to prevent racing with a concurrent upload/dedup.
    if (apply && hasRefStmt.get(id)) continue;

    if (apply) {
      try {
        rmSync(p);
      } catch {
        continue;
      }
    }
    orphanBlobs += 1;
    reclaimedBytes += st.size;

    for (const ext of [".jpg", ".png"] as const) {
      const tp = thumbPath(home, id, ext);
      if (!existsSync(tp)) continue;
      try {
        const ts = statSync(tp).size;
        if (apply) rmSync(tp, { force: true });
        removedThumbs += 1;
        reclaimedBytes += ts;
        removedThumbPaths.add(tp);
      } catch {
        // ignore
      }
    }
    const fDir = framesDir(home, id);
    if (existsSync(fDir)) {
      const fs = dirSizeBytesSync(fDir);
      if (apply) {
        try {
          rmSync(fDir, { recursive: true, force: true });
        } catch {
          // ignore
        }
      }
      removedFrameDirs += 1;
      reclaimedBytes += fs;
      removedFramePaths.add(fDir);
    }
  }

  // 5. Direct sweep of leftover orphan thumbs & frames whose blob was already absent.
  const sweepDerived = async (items: readonly { readonly id: string; readonly path: string }[], removed: ReadonlySet<string>): Promise<number> => {
    let count = 0;
    for (const { id, path } of items) {
      if (referenced.has(id) || removed.has(path)) continue;
      await letOthersIn();
      if (existsSync(blobPath(home, id))) continue;
      if (apply && hasRefStmt.get(id)) continue;
      try {
        const st = statSync(path);
        if (st.mtimeMs >= cutoff) continue;
        const size = st.isDirectory() ? dirSizeBytesSync(path) : st.size;
        if (apply) rmSync(path, { recursive: true, force: true });
        count += 1;
        reclaimedBytes += size;
      } catch {
        // ignore vanished file
      }
    }
    return count;
  };
  removedThumbs += await sweepDerived(derived.thumbs, removedThumbPaths);
  removedFrameDirs += await sweepDerived(derived.frames, removedFramePaths);

  return {
    apply,
    graceMs,
    cutoff,
    expiredStagedRefs,
    orphanDbRows,
    orphanBlobs,
    reclaimedBytes,
    removedThumbs,
    removedFrameDirs,
  };
}

const LAST_SWEEP = "files:swept-at";
const DAY_MS = 86_400_000;

/**
 * Runs the sweep when the last one was a day ago or more, also across restarts; for a timer to call more often than
 * that. Never throws: one that fails is in the log, and the next is a day later.
 */
export async function sweepFilesDaily(home: Pick<GookoHome, "root">, store: Store, signal: AbortSignal, now = Date.now()): Promise<void> {
  try {
    const last = Number(store.kvGet(LAST_SWEEP) ?? 0);
    // One in the future was written before the clock was put back.
    if (last <= now && now - last < DAY_MS) return;
    store.kvSet(LAST_SWEEP, String(now));
    const { orphanBlobs, removedThumbs, removedFrameDirs, reclaimedBytes } = await runFilesGc(home, store.files.db, { apply: true, now, signal });
    log.info("files", "removed files nothing refers to", {
      files: orphanBlobs,
      thumbnails: removedThumbs,
      frames: removedFrameDirs,
      mb: (reclaimedBytes / 2 ** 20).toFixed(1),
    });
  } catch (error) {
    if (!signal.aborted) log.error("files", "removing files nothing refers to failed", { error });
  }
}
