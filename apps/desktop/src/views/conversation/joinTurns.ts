// A turn its person wrote into before it had said anything is no reply of its own: opened again, it was a bare
// "Worked for 10s" between their two messages. Its steps go under the reply that came. iOS: `ChatRow.joinWordlessTurns`.
// Pure, for test/join-turns.test.ts.
import type { ProjectedEntry } from "../../../../../src/protocol.ts";
import { wakeUpOf } from "./triggerLinking.ts";

type AssistantEntry = Extract<ProjectedEntry, { readonly kind: "assistant" }>;
type ResultEntry = Extract<ProjectedEntry, { readonly kind: "tool_result" }>;
type AssistantItem = {
  kind: "assistant";
  id: string;
  entries: AssistantEntry[];
  /** The compactions that came by themselves while it went on, in order. */
  compactions?: readonly Extract<ProjectedEntry, { readonly kind: "compaction" }>[];
  /** What the turns joined to it took. */
  earlierMs?: number;
};

/**
 * In which row each turn was drawn, by their ids. What is on screen stays as its reader has it: a turn is not taken out of
 * its row, and a row gets no steps from an older page. The conversation opened again starts anew.
 */
export type TurnPlaces = Map<string, string>;

/** `places` is read, and then written with where the turns are now. */
export function joinWordlessTurns<T extends { readonly kind: string }>(
  items: readonly (T | AssistantItem)[],
  results: ReadonlyMap<string, ResultEntry>,
  places: TurnPlaces,
): (T | AssistantItem)[] {
  const out: (T | AssistantItem)[] = [];
  const placeOf = (turn: AssistantItem) => turn.entries.map(({ id }) => places.get(id)).find((row) => row !== undefined);
  const members = new Map<string, string[]>();
  /** Where in `out` a turn stands that said nothing, with only their messages after it so far. */
  let waiting: { readonly at: number; readonly place: string | undefined } | undefined;
  for (const item of items) {
    if (item.kind !== "assistant") {
      if (item.kind !== "user") waiting = undefined;
      out.push(item);
      continue;
    }
    let turn = item as AssistantItem;
    const place = placeOf(turn);
    const ids = [turn.id, turn.entries[0]!.id];
    if (waiting && waiting.place === place) {
      const [before] = out.splice(waiting.at, 1) as [AssistantItem];
      ids.push(...members.get(before.id)!);
      members.delete(before.id);
      const compactions = [...(before.compactions ?? []), ...(turn.compactions ?? [])];
      turn = { ...turn, entries: [...before.entries, ...turn.entries], compactions, earlierMs: (before.earlierMs ?? 0) + took(before, results) };
    }
    members.set(turn.id, ids);
    // One that something other than its person woke says so over its steps: it stays there with them.
    const above = out.at(-1);
    const woken = above !== undefined && (above.kind === "trigger" || wakeUpOf(above) !== undefined);
    waiting = !woken && saidNothing(turn, results) ? { at: out.length, place } : undefined;
    out.push(turn);
  }
  for (const [row, ids] of members) for (const id of ids) places.set(id, row);
  return out;
}

/** Only steps, all of them done: nothing written, asked or stopped. */
function saidNothing({ entries }: AssistantItem, results: ReadonlyMap<string, ResultEntry>): boolean {
  return (
    entries.some(({ parts }) => parts.length > 0) &&
    entries.every(
      ({ stop, parts }) =>
        !stop &&
        parts.every((part) =>
          part.type === "tool_call" ? part.name !== "ask_user" && results.has(part.callId) : part.type === "thinking" || !part.text.trim(),
        ),
    )
  );
}

function took({ entries }: AssistantItem, results: ReadonlyMap<string, ResultEntry>): number {
  const last = entries.at(-1);
  const calls = last?.parts.flatMap((part) => (part.type === "tool_call" ? [results.get(part.callId)?.turnMs ?? 0] : [])) ?? [];
  return Math.max(last?.turnMs ?? 0, ...calls);
}
