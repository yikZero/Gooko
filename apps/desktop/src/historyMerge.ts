// Pure snapshot/history merge helpers shared by the desktop renderer and Node unit tests.
import { replaceEqualDeep } from "@tanstack/react-query";
import type { ProjectedEntry } from "../../../src/protocol.ts";

/**
 * Preserves already-paged older entries across a fresh snapshot when the epoch matches and the older window overlaps
 * the snapshot's first seq (mirroring iOS `ConversationReducer.applySnapshot(_:preserving:)`).
 *
 * An entry that says what it said before stays the same object, and so does the list: the first message to a conversation
 * at rest brings a whole snapshot, and every turn on the page would be put together and drawn again for it.
 */
export function mergeSnapshotEntries(
  previous: { readonly loaded: boolean; readonly epoch?: number; readonly mediaRev?: number; readonly entries: readonly ProjectedEntry[] },
  incoming: { readonly epoch: number; readonly mediaRev?: number; readonly entries: readonly ProjectedEntry[] },
): readonly ProjectedEntry[] {
  if (!previous.loaded) return incoming.entries;
  const merged = withOlder(previous, incoming);
  const had = new Map(previous.entries.map((entry) => [entry.seq, entry]));
  const entries = merged.map((entry) => replaceEqualDeep(had.get(entry.seq), entry));
  return entries.length === previous.entries.length && entries.every((entry, i) => entry === previous.entries[i]) ? previous.entries : entries;
}

function withOlder(previous: Parameters<typeof mergeSnapshotEntries>[0], incoming: Parameters<typeof mergeSnapshotEntries>[1]): readonly ProjectedEntry[] {
  const next = incoming.entries;
  if (previous.epoch !== undefined && previous.epoch !== incoming.epoch) return next;
  if (previous.mediaRev !== undefined && incoming.mediaRev !== undefined && previous.mediaRev !== incoming.mediaRev) return next;
  const firstSeq = next[0]?.seq;
  if (firstSeq === undefined || !previous.entries.some((e) => e.seq === firstSeq)) return next;
  const older: ProjectedEntry[] = [];
  for (const entry of previous.entries) {
    if (entry.seq >= firstSeq) break;
    older.push(entry);
  }
  return older.length > 0 ? [...older, ...next] : next;
}

/** Whether these entries, in order, reach over `seq`: a jump to it finds its row without asking for more. */
export function coversSeq(entries: readonly ProjectedEntry[], seq: number): boolean {
  const [first, last] = [entries[0], entries.at(-1)];
  return first !== undefined && last !== undefined && first.seq <= seq && seq <= last.seq;
}

/** Strict in-place replacement for `entry_updated`: never appends or bumps `total`. */
export function applyEntryUpdateToView<T extends { readonly mediaRev?: number; readonly entries: readonly ProjectedEntry[] }>(
  view: T,
  entry: ProjectedEntry,
  incomingMediaRev: number,
): T {
  const mediaRev = Math.max(view.mediaRev ?? 0, incomingMediaRev);
  const idx = view.entries.findIndex((e) => e.seq === entry.seq);
  if (idx === -1) return mediaRev !== view.mediaRev ? { ...view, mediaRev } : view;
  const entries = [...view.entries];
  entries[idx] = entry;
  return { ...view, mediaRev, entries };
}
