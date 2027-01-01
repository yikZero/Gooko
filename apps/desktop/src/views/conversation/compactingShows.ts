// When a page says that the conversation's memory is being organized, outside of a turn that goes on. Pure, for
// test/compacting-shows.test.ts. iOS: `ConversationViewModel.isOrganizingByHand`.
import type { ConversationView } from "../../clientTypes.ts";

/**
 * One the person asked for, always. One that came by itself after a turn only while something `waits` on it, and so any of a
 * `longTerm` conversation, whose memory is its own business (docs/memory.md).
 */
export function compactingShows({ turn }: Pick<ConversationView, "turn">, longTerm: boolean, waits: boolean): boolean {
  return turn?.now.is === "organizing" && (waits || (turn.now.reason === "manual" && !longTerm));
}
