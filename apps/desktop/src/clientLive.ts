// What the server says of a conversation that goes on, taken into the view of it: applied as it is, nothing is concluded
// here (docs/guardrails/live-turn.md). Pure, for the tests. And what of the dock each card over the composer is.
import { applyImmutable } from "@earendil-works/chord/delta";
import type {
  Dock,
  McpSignInNotice,
  PendingDecision,
  PendingSecretRequest,
  ProjectedEntry,
  RoutineSecretNotice,
  ServerMessage,
} from "../../../src/protocol.ts";
import type { LiveTurn } from "../../../src/shared/live-turn.ts";
import type { ConversationView } from "./clientTypes.ts";

/** Whether the running turn stands still until the card is answered: a message goes to it at once, in place of the answer. */
export const turnWaitsOn = (decision: PendingDecision | undefined): boolean => Boolean(decision?.inTurn && !decision.keepsWorking);

/** Extracts the active question/update card from `Dock.attention`, if any. */
export function dockDecisionOf(dock: Dock | undefined): PendingDecision | undefined {
  const item = dock?.attention.find((entry) => entry.kind === "question" || entry.kind === "update");
  if (!item) return undefined;
  if (item.kind === "question") {
    return {
      callId: item.payload.callId,
      questions: item.payload.questions,
      ...(item.submitting ? { submitting: true } : {}),
      ...(item.inTurn ? { inTurn: true } : {}),
      ...(item.payload.keepsWorking ? { keepsWorking: true } : {}),
    };
  }
  return {
    callId: item.id,
    questions: [],
    update: item.payload,
    ...(item.submitting ? { submitting: true } : {}),
  };
}

/** Extracts the active secret request card from `Dock.attention`, if any. */
export function dockSecretOf(dock: Dock | undefined): PendingSecretRequest | undefined {
  const item = dock?.attention.find((entry) => entry.kind === "secret");
  return item ? item.payload : undefined;
}

/** Extracts non-blocking routine missing-secret notices from `Dock.notices`. */
export function dockRoutineSecretsOf(dock: Dock | undefined): RoutineSecretNotice[] {
  if (!dock?.notices.length) return [];
  const out: RoutineSecretNotice[] = [];
  for (const notice of dock.notices) {
    if (notice.kind === "routine_secret") out.push({ routine: notice.routine, name: notice.name, secrets: notice.secrets });
  }
  return out;
}

/** Extracts non-blocking MCP sign-in notices from `Dock.notices`. */
export function dockMcpSignInsOf(dock: Dock | undefined): McpSignInNotice[] {
  if (!dock?.notices.length) return [];
  const out: McpSignInNotice[] = [];
  for (const notice of dock.notices) {
    if (notice.kind === "mcp_signin") {
      out.push({ server: notice.server, at: notice.at, ...(notice.resumes !== undefined ? { resumes: notice.resumes } : {}) });
    }
  }
  return out;
}

/** One frame of the turn: what was stored of it, and what changed in it. Both show in the same moment. */
export function takeTurn(view: ConversationView, { entries = [], ops }: Extract<ServerMessage, { readonly t: "turn" }>): ConversationView {
  const turn = ops ? ((applyImmutable((view.turn ?? null) as never, ops) as LiveTurn | null) ?? undefined) : view.turn;
  if (entries.length === 0) return { ...view, turn };
  const known = new Map(view.entries.map((entry, at) => [entry.seq, at]));
  const isNew = (entry: ProjectedEntry) => !known.has(entry.seq);
  const total = view.total + entries.filter(isNew).length;
  // An older part of the conversation is on screen: what is stored now is not of it.
  if (view.anchorHasNewer) return { ...view, turn, total };
  const next = [...view.entries];
  for (const entry of entries) next[known.get(entry.seq) ?? next.length] = entry;
  return { ...view, turn, total, entries: next };
}
