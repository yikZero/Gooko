// Removes old files from a folder the server gave a conversation. Nothing outside that folder goes: a link in it is
// removed as the link it is, never followed.
import { lstatSync, readdirSync, realpathSync, rmdirSync, rmSync } from "node:fs";
import type { Pause } from "./slices.ts";

export interface Pruned {
  files: number;
  bytes: number;
}

export interface PruneOptions {
  readonly pause: Pause;
  /** Asked again whenever others may have been at work: whether it may go on. */
  readonly still?: () => boolean;
  /** A file or a whole folder that stays, by its real path. */
  readonly keeps?: (path: string) => boolean;
}

/** Whether `path` is a folder itself, not a link to one. */
export function isRealDir(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
}

/** Removes what was last modified before `cutoff` under `root` and the folders that empties; `root` itself stays. */
export async function pruneOlder(root: string, cutoff: number, { pause, still = () => true, keeps = () => false }: PruneOptions): Promise<Pruned> {
  const gone: Pruned = { files: 0, bytes: 0 };
  let over = false;
  /** Whether `dir` is empty now. */
  const prune = async (dir: string): Promise<boolean> => {
    let empty = true;
    let waited = false;
    for (const name of namesIn(dir)) {
      const paused = pause();
      if (typeof paused === "boolean" ? paused : await paused) waited = true;
      // Others were at work meanwhile: the folder may be a link to somewhere else by now.
      if (waited && !(still() && realPath(dir) === dir)) over = true;
      waited = false;
      if (over) return false;
      const path = `${dir}/${name}`;
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (!stat) continue;
      if (keeps(path)) {
        empty = false;
        continue;
      }
      if (stat.isDirectory()) {
        const emptied = await prune(path);
        waited = true;
        if (emptied && !over && stat.mtimeMs < cutoff && removed(() => rmdirSync(path))) continue;
        empty = false;
      } else if (stat.mtimeMs < cutoff && removed(() => rmSync(path, { force: true }))) {
        gone.files += 1;
        gone.bytes += stat.size;
      } else empty = false;
    }
    return empty;
  };
  if (!isRealDir(root)) return gone;
  const top = realPath(root);
  if (top && still() && !keeps(top)) await prune(top);
  return gone;
}

export function realPath(path: string): string | undefined {
  try {
    return realpathSync.native(path);
  } catch {
    return undefined;
  }
}

/** None of a folder that cannot be read. */
export function namesIn(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** One that cannot go (a read-only folder) stays, and the rest goes. */
function removed(remove: () => void): boolean {
  try {
    remove();
    return true;
  } catch {
    return false;
  }
}
