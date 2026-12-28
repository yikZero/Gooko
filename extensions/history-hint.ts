// After a compaction, a coding session is told once where the original messages are. Its summary is Pi's and leaves
// details out without saying so. The messages are written out beside the session's own file, which is a database, and
// bash is there to search them: no tool is needed, which every request would carry. (Gooko and the assistants have
// recall_history, and their own summary says so: long-term-summary.ts.)
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";

export const HISTORY_HINT_MESSAGE = "gooko-history-hint";

const hint = (file: string) =>
  `[Gooko] This conversation was compacted: the summary above leaves details out. When you need one it does not have (an exact value or wording, what your person asked for, why something was decided), find it in the original messages before you guess, redo the work or ask your person again. They are all in ${file}, one JSON entry per line (\`message.role\`, \`message.content\`). The file is big and its lines can be very long: search it with a script that prints only what you need.`;

type BranchEntry = { readonly type: string; readonly customType?: unknown };

/** The later of the branch's last compaction and its last message of a type. Read from the branch, so it outlives the process. */
export const lastOf = (branch: readonly BranchEntry[], customType: string) =>
  branch.findLast((entry) => entry.type === "compaction" || (entry.type === "custom_message" && entry.customType === customType))?.type;

/** Whether the branch's latest compaction has no hint after it. */
export const hintDue = (branch: readonly BranchEntry[]): boolean => lastOf(branch, HISTORY_HINT_MESSAGE) === "compaction";

/**
 * Every message so far as the model was sent it, a line each: without a result's `details`, which are for the app and
 * the person, and without the bytes of its pictures.
 */
export function writeHistory(file: string, branch: readonly SessionEntry[]): void {
  const lines = branch.flatMap((entry) => {
    if (entry.type !== "message") return [];
    const { details: _notSent, ...message } = entry.message as typeof entry.message & { details?: unknown };
    return [JSON.stringify({ ...entry, message }, (_key, value) => (value?.type === "image" ? { type: "image" } : value))];
  });
  writeFileSync(file, `${lines.join("\n")}\n`, { mode: 0o600 });
}

export function hintAtHistory(pi: ExtensionAPI): void {
  const dueHint = ({ sessionManager }: ExtensionContext) => {
    const branch = sessionManager.getBranch();
    const session = sessionManager.getSessionFile();
    if (!session || !hintDue(branch)) return undefined;
    const file = join(dirname(session), "history.jsonl");
    writeHistory(file, branch);
    return { customType: HISTORY_HINT_MESSAGE, content: hint(file), display: false };
  };
  let isWorking = false;
  pi.on("agent_start", () => {
    isWorking = true;
  });
  pi.on("agent_end", () => {
    isWorking = false;
  });
  // In the middle of a run the work goes on from the summary at once, with no start of a turn to say it at.
  pi.on("session_compact", (_event, ctx) => {
    const message = isWorking ? dueHint(ctx) : undefined;
    if (message) pi.sendMessage(message, { triggerTurn: false });
  });
  pi.on("before_agent_start", (_event, ctx) => {
    const message = dueHint(ctx);
    return message && { message };
  });
}
