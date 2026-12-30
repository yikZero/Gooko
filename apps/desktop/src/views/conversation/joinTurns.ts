// A turn its person wrote into before it had said anything is no reply of its own: opened again, it was a bare
// "Worked for 10s" between their two messages. Its steps go under the reply that came. Pure, for test/join-turns.test.ts.
import type { ProjectedEntry } from "../../../../../src/protocol.ts";

type AssistantEntry = Extract<ProjectedEntry, { readonly kind: "assistant" }>;
type ResultEntry = Extract<ProjectedEntry, { readonly kind: "tool_result" }>;
type AssistantItem = { kind: "assistant"; id: string; entries: AssistantEntry[] /** What the turns joined to it took. */; earlierMs?: number };

/**
 * `watched`: messages that were the newest on screen. Their turn stays as its reader had it, until the conversation is
 * opened again. iOS: `ChatRow.joinWordlessTurns`.
 */
export function joinWordlessTurns<T extends { readonly kind: string }>(
  items: readonly (T | AssistantItem)[],
  results: ReadonlyMap<string, ResultEntry>,
  watched: ReadonlySet<string>,
): (T | AssistantItem)[] {
  const out: (T | AssistantItem)[] = [];
  /** Where in `out` a turn stands that said nothing, with only their messages after it so far. */
  let waiting: number | undefined;
  for (const item of items) {
    if (item.kind !== "assistant") {
      if (item.kind !== "user") waiting = undefined;
      out.push(item);
      continue;
    }
    let turn = item as AssistantItem;
    if (waiting !== undefined) {
      const [before] = out.splice(waiting, 1) as [AssistantItem];
      turn = { ...turn, entries: [...before.entries, ...turn.entries], earlierMs: (before.earlierMs ?? 0) + took(before, results) };
    }
    waiting = saidNothing(turn, results) && !turn.entries.some(({ id }) => watched.has(id)) ? out.length : undefined;
    out.push(turn);
  }
  return out;
}

/** Only steps, all of them done: nothing written, asked or stopped. */
function saidNothing({ entries }: AssistantItem, results: ReadonlyMap<string, ResultEntry>): boolean {
  return entries.every(
    ({ stop, parts }) =>
      !stop &&
      parts.every((part) => (part.type === "tool_call" ? part.name !== "ask_user" && results.has(part.callId) : part.type === "thinking" || !part.text.trim())),
  );
}

function took({ entries }: AssistantItem, results: ReadonlyMap<string, ResultEntry>): number {
  const last = entries.at(-1);
  const calls = last?.parts.flatMap((part) => (part.type === "tool_call" ? [results.get(part.callId)?.turnMs ?? 0] : [])) ?? [];
  return Math.max(last?.turnMs ?? 0, ...calls);
}
