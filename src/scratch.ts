// What every agent gets on top of its conversation's launch: a scratch directory of its own as TMPDIR. The directory sits in the conversation's session directory, so the sandbox rules and the image roots
// that cover that directory cover it too.
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Launch } from "./conversation-hooks.ts";
import { conversationSessionDir, type GookoHome } from "./home.ts";
import { isRealDir, type Pruned, pruneOlder } from "./prune.ts";
import type { Pause } from "./slices.ts";
import type { ConversationRow, Store } from "./store.ts";

const SCRATCH_DAYS = 7;

/** Where a conversation's throwaway files go. Its path is spelled out: file tools take a path as given, `$TMPDIR` too. */
export const scratchRule = (dir: string): string =>
  `Scratch files: put throwaway scripts, downloads and intermediate outputs in $TMPDIR (this conversation's own scratch directory, ${dir}; give file tools that path, they do not expand $TMPDIR), not in the working directory or a repository. What has not changed there for ${SCRATCH_DAYS} days may be removed.`;

export function scratchDir(home: GookoHome, conversationId: string): string {
  return join(home.sessionsDir, conversationId, "tmp");
}

/**
 * Adds the conversation's TMPDIR (created here) and the scratch rule to a launch. A launch without any tools (the
 * memory capture) gets the TMPDIR only: a rule about scratch files is nothing to a model that cannot write one.
 */
export function withScratch<L extends Launch>(home: GookoHome, conversationId: string, launch: L): L & { readonly env: Record<string, string> } {
  // A venv, `npm run` or make there would fail: ids have no `:` (src/shared/conversation-ids.ts), nor does the home.
  if (join(home.sessionsDir, conversationId).includes(":")) {
    throw new Error(
      home.root.includes(":") ? `GOOKO_HOME must not contain ":": ${home.root}` : `Conversation id ${JSON.stringify(conversationId)} would put ":" in TMPDIR`,
    );
  }
  const dir = join(conversationSessionDir(home, conversationId), "tmp");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const env = { ...launch.env, TMPDIR: dir };
  if (launch.agent.tools === "none") return { ...launch, env };
  return {
    ...launch,
    appendSystemPrompt: `${launch.appendSystemPrompt}\n\n${scratchRule(dir)}`,
    env,
  };
}

/** A session was archived or a routine run ended: its scratch files go. */
export function removeScratch(home: GookoHome, conversationId: string): void {
  // Best effort (a read-only folder inside cannot be emptied): what is left goes within a day, in pruneScratch.
  try {
    rmSync(scratchDir(home, conversationId), { recursive: true, force: true });
  } catch {}
}

export interface ScratchDeps {
  readonly home: GookoHome;
  readonly store: Pick<Store, "conversation" | "addNote" | "pendingNoteSubjects">;
  /** Whether nothing runs in a session (a turn, a command, its start script) and it waits for no answer. */
  readonly atRest: (row: ConversationRow) => boolean;
}

/**
 * The scratch directories' housekeeping. A conversation that is over (archived, or unknown) loses the directory: a
 * restart can cut a routine run off before it cleans up. The others lose the files not modified for 7 days and keep the
 * directory, which a running child may be using: the main conversation and the assistants, which live long, at any time,
 * and a session once it has been quiet for as long and is at rest. It is told so, for when it is carried on.
 */
export async function pruneScratch({ home, store, atRest }: ScratchDeps, pause: Pause, now = Date.now()): Promise<Pruned> {
  const cutoff = now - SCRATCH_DAYS * 86_400_000;
  const quiet = (id: string): boolean => {
    const row = store.conversation(id);
    if (!row || row.status === "archived") return false;
    if (row.kind !== "session") return row.kind === "main" || row.kind === "assistant";
    return (row.lastActivityAt ?? row.createdAt) < cutoff && atRest(row);
  };
  const total: Pruned = { files: 0, bytes: 0 };
  for (const id of readdirSync(home.sessionsDir)) {
    await pause();
    // Never through a link: a conversation can replace its scratch directory with one to the owner's files.
    if (!isRealDir(join(home.sessionsDir, id))) continue;
    const row = store.conversation(id);
    if (!row || row.status === "archived") removeScratch(home, id);
    if (!quiet(id)) continue;
    const { files, bytes } = await pruneOlder(scratchDir(home, id), cutoff, { pause, still: () => quiet(id) });
    total.files += files;
    total.bytes += bytes;
    if (files > 0 && row?.kind === "session") {
      noteOnce(
        store,
        id,
        "Scratch files",
        `Files in $TMPDIR that had not changed for ${SCRATCH_DAYS} days were removed while this task was quiet. Make again what you still need of them.`,
      );
    }
  }
  return total;
}

/** For the model, with its next message; not again while it waits to be told. */
export function noteOnce(store: Pick<Store, "addNote" | "pendingNoteSubjects">, id: string, subject: string, text: string): void {
  if (!store.pendingNoteSubjects(id).includes(subject)) store.addNote(id, text, subject);
}
