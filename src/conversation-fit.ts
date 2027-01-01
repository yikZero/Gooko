// What a conversation's host (src/conversations.ts) fits to the wire, and who its runs are for.
import { randomUUID } from "node:crypto";
import type { AgentEvent } from "./agent/channel.ts";
import type { Launch } from "./conversation-hooks.ts";
import type { GookoHome } from "./home.ts";
import { projectResources } from "./project.ts";
import { BASE_RULES } from "./prompt.ts";
import type { QueuedMessage } from "./protocol.ts";
import { withScratch } from "./scratch.ts";
import { safeSlice } from "./shared/message-format.ts";
import type { ConversationRow, Store } from "./store.ts";

export function dedupeExtensionErrors(listener: (event: AgentEvent) => void): (event: AgentEvent) => void {
  const seen = new Set<string>();
  return (event) => {
    if (event.type === "turn_end" || event.type === "agent_settled") seen.clear();
    if (event.type === "extension_error") {
      const key = JSON.stringify([event.extensionPath, event.event, event.error]);
      if (seen.has(key)) return;
      seen.add(key);
    }
    listener(event);
  };
}

export function extensionErrorEntry({ extensionPath, event, error }: Extract<AgentEvent, { type: "extension_error" }>) {
  return {
    id: `gooko:extension-error:${randomUUID()}`,
    type: "custom_message",
    customType: "gooko-extension-error",
    display: true,
    timestamp: new Date().toISOString(),
    content: fitStatusError(error),
    details: { extensionPath: safeSlice(extensionPath, 0, 1024), event: safeSlice(event, 0, 128) },
  };
}

function fitStatusError(error: string): string {
  return error.length > 2000 ? `${safeSlice(error, 0, 2000)}…` : error;
}

/** Accepted commands missing from Pi's session are reported (`Store.unsentMessages`), not replayed automatically. True if there are any. */
export function interruptUndelivered(store: Store, id: string, inFlight: ReadonlySet<string>, waiting: readonly { readonly commandKey: string }[]): boolean {
  const lost = store.undeliveredCommands(id, inFlight, new Set(waiting.map((item) => item.commandKey)));
  for (const command of lost) store.setCommandState(command.key, "interrupted");
  return lost.length > 0;
}

/** What a conversation's agent is started with: Gooko's launch (or the default) and its TMPDIR. */
export async function conversationLaunch(home: GookoHome, row: ConversationRow, hook?: (row: ConversationRow) => Launch | Promise<Launch>) {
  return withScratch(home, row.id, hook ? await hook(row) : defaultConversationLaunch(row));
}

/** Without Gooko's hooks (spikes): the base rules, and the project's resources for sessions. */
function defaultConversationLaunch(row: ConversationRow): Launch {
  const project = row.kind === "session" ? projectResources(row.cwd) : undefined;
  return {
    agent: { skills: project?.skills, prompts: project?.prompts },
    appendSystemPrompt: [`You are running inside Gooko as a ${row.kind} conversation.`, BASE_RULES, project?.appendSystemPrompt].filter(Boolean).join("\n\n"),
  };
}

const TOOL_ARG_STR_CHARS = 4096;
const TOOL_ARGS_BYTES = 16 * 1024;

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

/** Caps large tool arguments (e.g. `write` file bodies) in what the apps are sent. */
export function fitToolArgs(args: unknown): unknown {
  if (args === null || args === undefined) return args;
  const trim = (value: unknown, depth: number): unknown => {
    if (typeof value === "string") {
      return value.length > TOOL_ARG_STR_CHARS ? `${safeSlice(value, 0, TOOL_ARG_STR_CHARS)}…` : value;
    }
    if (depth >= 4) return "[…]";
    if (Array.isArray(value)) return value.slice(0, 32).map((item) => trim(item, depth + 1));
    if (value && typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 32)) {
        out[k] = trim(v, depth + 1);
      }
      return out;
    }
    return value;
  };
  const trimmed = trim(args, 0);
  if (bytes(trimmed) <= TOOL_ARGS_BYTES) return trimmed;
  if (trimmed && typeof trimmed === "object" && !Array.isArray(trimmed)) {
    const compact: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(trimmed as Record<string, unknown>)) {
      if (typeof v === "string") compact[k] = v.length > 256 ? `${safeSlice(v, 0, 256)}…` : v;
      else if (typeof v === "number" || typeof v === "boolean") compact[k] = v;
    }
    return compact;
  }
  return undefined;
}

/** As much text as a composer's draft keeps (`MAX_DRAFT_CHARS`, apps/desktop/src/drafts.ts). */
const UNSENT_TEXT_CHARS = 64 * 1024;

/** Unsent messages for the wire: the newest 20, the rest once those are taken back. Their text goes back into a composer, so it is not cut short. */
export function fitUnsent(messages: readonly QueuedMessage[]): QueuedMessage[] {
  return messages.slice(-20).map((m) => (m.text.length > UNSENT_TEXT_CHARS ? { ...m, text: safeSlice(m.text, 0, UNSENT_TEXT_CHARS) } : m));
}

export type CommandActor =
  | { readonly kind: "owner"; readonly continuation?: true }
  | { readonly kind: "assistant"; readonly conversationId: string }
  | { readonly kind: "system"; readonly ownerConversation?: string };

/** One settled run, as `HostHooks.settled` gets it. */
export interface SettledRun {
  readonly fromSeq: number;
  readonly aborted: boolean;
  readonly exited?: boolean;
  readonly actors: readonly CommandActor[];
  readonly abortedBy?: CommandActor;
  readonly decisionAnswerContinuation?: boolean;
}

const actorKey = (actor: CommandActor): string =>
  actor.kind === "owner" ? "owner" : actor.kind === "assistant" ? `assistant:${actor.conversationId}` : `system:${actor.ownerConversation ?? ""}`;

export function appendUniqueActor(list: CommandActor[], actor: CommandActor): void {
  const key = actorKey(actor);
  if (!list.some((existing) => actorKey(existing) === key)) list.push(actor);
}
