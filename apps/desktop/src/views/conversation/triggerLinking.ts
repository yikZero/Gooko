// Pure linking of system wake-up triggers, results handed back among them, into their immediately following assistant turn,
// so they fold into the turn's collapsed `TurnProcess` header instead of taking a chat bubble.
// Kept DOM-free for fast Node unit tests.

import type { ProjectedEntry } from "../../../../../src/protocol.ts";
import type { TriggerView } from "./triggerWords.ts";

export type ProjectedTriggerEntry = Extract<ProjectedEntry, { readonly kind: "trigger" }>;

/** A wake-up a turn takes in, by the id of its entry. */
export interface TriggerTimelineItem {
  readonly id: string;
  readonly entry: TriggerView;
}

export type TriggerLinkableItem =
  | { readonly kind: "trigger"; readonly id: string; readonly entry: ProjectedTriggerEntry }
  | { readonly kind: "notice"; readonly id: string; readonly entry: Extract<ProjectedEntry, { readonly kind: "notice" }> }
  | { readonly kind: "compaction" | "user" | "assistant"; readonly id: string };

/** What the turn after it takes into its head, if the server says that it does. */
export function wakeUpOf(item: { readonly kind: string; readonly entry?: ProjectedEntry }): TriggerView | undefined {
  const { entry } = item;
  if (entry?.kind === "trigger") return entry.absorb ? entry : undefined;
  if (entry?.kind !== "notice" || entry.notice.kind !== "notes") return undefined;
  const { absorb, line, lines, cards } = entry.notice;
  return absorb && line ? { line, ...(lines ? { lines } : {}), body: "", cards } : undefined;
}

export interface SystemTriggerLinks {
  /** Triggers absorbed into a following assistant turn, in chronological order. */
  readonly triggersByTurnId: ReadonlyMap<string, readonly TriggerTimelineItem[]>;
  /** Trailing triggers absorbed into an active standalone live turn (before the first stored assistant entry arrives). */
  readonly liveTriggers: readonly TriggerTimelineItem[];
  /** Trigger item ids folded into an assistant turn (omitted from standalone rows). */
  readonly absorbedTriggerIds: ReadonlySet<string>;
  /** Maps absorbed trigger ids to their host assistant turn id (for search jump highlighting). */
  readonly absorbedTriggerToTurnId: ReadonlyMap<string, string>;
}

/**
 * Folds system triggers the server says a turn absorbs into the immediately following assistant turn.
 * The others (a task handed over) stay standalone above the turn so the person sees what started it.
 * If absorbable triggers sit at the very end while a standalone live turn is already streaming, folds them into `liveTriggers`.
 * Any unabsorbed trigger (e.g. a turn that aborted before emitting anything) stays visible as a quiet `NotesLine`.
 */
export function linkSystemTriggers(items: readonly TriggerLinkableItem[], hasStandaloneLiveTurn: boolean): SystemTriggerLinks {
  const triggersByTurnId = new Map<string, readonly TriggerTimelineItem[]>();
  const absorbedTriggerIds = new Set<string>();
  const absorbedTriggerToTurnId = new Map<string, string>();
  let liveTriggers: TriggerTimelineItem[] = [];

  let i = 0;
  while (i < items.length) {
    const run: TriggerTimelineItem[] = [];
    let j = i;
    for (; j < items.length; j += 1) {
      const entry = wakeUpOf(items[j]!);
      if (!entry) break;
      run.push({ id: items[j]!.id, entry });
    }
    if (run.length === 0) {
      i += 1;
      continue;
    }
    const next = items[j];
    if (next?.kind === "assistant") {
      triggersByTurnId.set(next.id, run);
      for (const trig of run) {
        absorbedTriggerIds.add(trig.id);
        absorbedTriggerToTurnId.set(trig.id, next.id);
      }
    } else if (next === undefined && hasStandaloneLiveTurn) {
      liveTriggers = run;
      for (const trig of run) absorbedTriggerIds.add(trig.id);
    }
    i = j;
  }

  return {
    triggersByTurnId,
    liveTriggers,
    absorbedTriggerIds,
    absorbedTriggerToTurnId,
  };
}
