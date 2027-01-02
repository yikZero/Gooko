// How a coding session gets back to its own earlier messages. Its compactions are Pi's summaries, which leave details
// out without saying so: it is told once after each that the messages are still there, and has recall_history and
// read_history to find them, for its own conversation alone (src/memory/recall.ts). (Gooko and the assistants have the
// two with more to look in, and their own summary says so: long-term-memory.ts, long-term-summary.ts.)
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { defineTool } from "./define-tool.ts";
import type { HostCall } from "./host.ts";

export const HISTORY_HINT_MESSAGE = "gooko-history-hint";

const HINT =
  "[Gooko] This conversation was compacted: the summary above leaves details out. When you need one it does not have (an exact value or wording, what your person asked for, why something was decided, a command or script), find it in the original messages before you guess, redo the work or ask your person again: recall_history finds words in all of them, commands and results too, and read_history reads around a match. Do not search for a file of them.";

type Json = (value: unknown) => { content: { type: "text"; text: string }[]; details: unknown };

/** Short: every request of every session carries them. */
export function createOwnHistoryTools(host: HostCall, json: Json) {
  return [
    defineTool({
      name: "recall_history",
      description:
        "Search this conversation from its start, also what was compacted away: your person's messages, yours, then commands and results, each newest first. Read around a match's `seq` with read_history.",
      parameters: Type.Object({
        query: Type.String({ description: "Words that all have to be there" }),
        since: Type.Optional(Type.String({ description: "Only from then on: ISO-8601 with the offset" })),
      }),
      async execute(_id, params) {
        return json(await host("recall_own_history", params));
      },
    }),
    defineTool({
      name: "read_history",
      description: "Read this conversation's messages around a `seq`, or the latest. The steps between two are folded into one line.",
      parameters: Type.Object({
        seq: Type.Optional(Type.Number({ description: "Position, from recall_history or a line read before" })),
        before: Type.Optional(Type.Number({ description: "Messages before (default 6, at most 30)" })),
        after: Type.Optional(Type.Number({ description: "Messages after (default 6, at most 30)" })),
        steps: Type.Optional(Type.Boolean({ description: "Each call and result as a message, cut short" })),
        offset: Type.Optional(
          Type.Number({
            description: "Only what is at `seq`, uncut, from this character on (0: all of it): a whole script or output, 24,000 characters at once",
          }),
        ),
      }),
      async execute(_id, params) {
        return json(await host("read_own_history", params));
      },
    }),
  ];
}

type BranchEntry = { readonly type: string; readonly customType?: unknown };

/** The later of the branch's last compaction and its last message of a type. Read from the branch, so it outlives the process. */
export const lastOf = (branch: readonly BranchEntry[], customType: string) =>
  branch.findLast((entry) => entry.type === "compaction" || (entry.type === "custom_message" && entry.customType === customType))?.type;

/** Whether the branch's latest compaction has no hint after it. */
export const hintDue = (branch: readonly BranchEntry[]): boolean => lastOf(branch, HISTORY_HINT_MESSAGE) === "compaction";

export function hintAtHistory(pi: ExtensionAPI): void {
  const dueHint = ({ sessionManager }: ExtensionContext) =>
    hintDue(sessionManager.getBranch()) ? { customType: HISTORY_HINT_MESSAGE, content: HINT, display: false } : undefined;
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
