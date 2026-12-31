// When a page says that the conversation's memory is being organized, outside of a turn that goes on. Pure, for
// test/compacting-shows.test.ts. iOS: `ConversationViewModel.isCompactingByHand`.
import type { ConversationState } from "../../../../../src/protocol.ts";

/**
 * One the person asked for, always. One that came by itself after a turn only while something `waits` on it, and so any of a
 * `longTerm` conversation, whose memory is its own business (docs/memory.md).
 */
export function compactingShows(state: Pick<ConversationState, "compacting" | "compactionReason">, longTerm: boolean, waits: boolean): boolean {
  return Boolean(state.compacting) && (waits || (state.compactionReason === "manual" && !longTerm));
}
