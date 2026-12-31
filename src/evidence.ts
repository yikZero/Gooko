// The screenshots and recordings of finished tasks (`evidence/` in a session's folder) go 30 days after the last thing
// that happened to the task. What a message shows has a copy of its own in the files store by then, with exceptions: a
// linked folder is browsed where it is, and a file over the size Gooko copies, or one it missed, has none. Those stay.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { entryScanScope, extractEntryFileTargets } from "./files/scan-queue.ts";
import { resolveTarget } from "./files/target.ts";
import type { GookoHome } from "./home.ts";
import { isRealDir, type Pruned, pruneOlder, realPath } from "./prune.ts";
import { noteOnce } from "./scratch.ts";
import type { ConversationRow, Store } from "./store.ts";

const EVIDENCE_DAYS = 30;
/** Rows looked at between two pauses. */
const PAGE = 500;

const dirOf = (home: GookoHome, id: string) => join(home.sessionsDir, id, "evidence");
/** When the last thing happened to a finished task. Put away means finished, and taken up again it is neither. */
const lastMoved = (row: ConversationRow) => Math.max(row.createdAt, row.lastActivityAt ?? 0, row.doneAt ?? 0);
const lookedKey = (id: string) => `evidence:looked:${id}`;

/**
 * The files and folders in the evidence of `sessions` that a message of any conversation links and that have no copy, by
 * their real paths. The link is what counts: the same rules read it as when the message was stored.
 */
async function linkedWithoutCopy(home: GookoHome, store: Store, sessions: ReadonlySet<string>, pause: () => Promise<boolean>): Promise<Set<string>> {
  const db = store.files.db;
  const linked = new Set<string>();
  const { last } = db.prepare("SELECT COALESCE(MAX(rowid), 0) AS last FROM entries").get() as { last: number };
  const page = db.prepare(
    `SELECT conversation_id AS conversation, entry_id AS id, entry FROM entries
     WHERE rowid > ? AND rowid <= ? AND entry_type = 'message' AND role IN ('assistant', 'toolResult')`,
  );
  for (let from = 0; from < last; from += PAGE) {
    await pause();
    for (const row of page.all(from, from + PAGE) as { conversation: string; id: string; entry: string }[]) {
      // Its own may be linked by a path from its folder; another conversation has to name the session.
      if (!sessions.has(row.conversation) && !/[/]evidence/i.test(row.entry)) continue;
      await pause();
      const targets = extractEntryFileTargets(JSON.parse(row.entry));
      if (targets.length === 0) continue;
      const refs = store.files.entryRefs(row.conversation, [row.id]).get(row.id) ?? [];
      const { targetCtx } = entryScanScope(home, store, row.conversation);
      for (const { target, probeTarget } of targets) {
        if (refs.some((ref) => ref.target === target && ref.fileId)) continue;
        const real = resolveTarget(probeTarget, targetCtx, undefined, home)?.real;
        if (real) linked.add(real);
      }
    }
  }
  return linked;
}

export async function pruneEvidence(home: GookoHome, store: Store, pause: () => Promise<boolean>, now = Date.now()): Promise<Pruned> {
  const cutoff = now - EVIDENCE_DAYS * 86_400_000;
  const over = (row: ConversationRow | undefined): row is ConversationRow => row?.kind === "session" && row.status === "archived" && lastMoved(row) < cutoff;
  const due = store.listConversations().filter((row) => {
    const dir = dirOf(home, row.id);
    // Looked at since it last moved: what is left in it stays.
    if (!over(row) || store.kvGet(lookedKey(row.id)) === String(lastMoved(row))) return false;
    return isRealDir(join(home.sessionsDir, row.id)) && isRealDir(dir) && readdirSync(dir).length > 0;
  });
  const total: Pruned = { files: 0, bytes: 0 };
  if (due.length === 0) return total;
  const linked = await linkedWithoutCopy(home, store, new Set(due.map((row) => row.id)), pause);
  for (const row of due) {
    const { files, bytes } = await pruneOlder(dirOf(home, row.id), cutoff, {
      pause,
      still: () => over(store.conversation(row.id)),
      // A link among them stays with what it leads to; one that leads nowhere may go.
      keeps: (path) => linked.has(realPath(path) ?? path),
    });
    total.files += files;
    total.bytes += bytes;
    if (over(store.conversation(row.id))) store.kvSet(lookedKey(row.id), String(lastMoved(row)));
    if (files > 0) {
      noteOnce(
        store,
        row.id,
        "Evidence files",
        `Screenshots and recordings in $GOOKO_EVIDENCE_DIR were removed ${EVIDENCE_DAYS} days after this task was finished. Pictures and files your messages showed are still in them.`,
      );
    }
  }
  return total;
}
