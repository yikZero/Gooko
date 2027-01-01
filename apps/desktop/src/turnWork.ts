// What a turn did, as it is drawn: each thing the agent said, with one line under it for the steps that came of it. Pure,
// so Node tests can run every case; components/TurnWork.tsx draws it.
import type { TurnReply } from "../../../src/protocol.ts";
import type { LiveTurn } from "../../../src/shared/live-turn.ts";
import type { ToolStep as StepLabel } from "../../../src/shared/tool-step.ts";
import type { ProcessStep, TurnSegment } from "./turnAssembly.ts";

export type ToolStep = Extract<ProcessStep, { kind: "tool" }>;
export type Words = Extract<TurnSegment, { kind: "text" }>;

/** One thing said and the steps that came after it. Steps before anything was said have a group without words. */
export interface WorkGroup {
  /** What it goes by, from its first letter or step on. */
  readonly key: string;
  /** How many segments come before it. */
  readonly at: number;
  readonly words?: Words;
  readonly steps: readonly ProcessStep[];
}

export const isTool = (step: ProcessStep | undefined): step is ToolStep => step?.kind === "tool";

/** Preparation that worked (a tool looked up) is no step to tell of once something follows it. */
const isPreparation = (step: ProcessStep) => isTool(step) && step.status === "success" && !step.thought && !step.images && step.label.minor === true;

/** The turn's segments by what was said. `cards`: before which segments an answered card stands; what follows one is a group of its own. */
export function workGroups(segments: readonly TurnSegment[], cards: readonly number[] = []): readonly WorkGroup[] {
  const groups: WorkGroup[] = [];
  for (const [at, seg] of segments.entries()) {
    const last = groups.at(-1);
    if (seg.kind === "text") groups.push({ key: seg.key, at, words: seg, steps: [] });
    // By where it stands: a thought that comes first goes to the step it leads to.
    else if (!last || cards.includes(at)) groups.push({ key: `after:${last?.key ?? ""}`, at, steps: seg.steps });
    else groups[groups.length - 1] = { ...last, steps: [...last.steps, ...seg.steps] };
  }
  return groups.map((group, i) => {
    const isEnd = i === groups.length - 1;
    const steps = group.steps.filter((step, at) => !isPreparation(step) || (isEnd && at === group.steps.length - 1));
    return steps.length === group.steps.length ? group : { ...group, steps };
  });
}

/** What was done for what was said: without what woke the turn, which its head says. */
export const stepsOf = ({ steps }: WorkGroup): readonly ProcessStep[] =>
  steps.some((step) => step.kind === "trigger") ? steps.filter((step) => step.kind !== "trigger") : steps;

const NONE: readonly ProcessStep[] = [];

/**
 * What of it stands while all of the turn does. A thought that no step has come of says nothing by itself, and would go
 * once one does; the last one is what the turn is at, or where it ended.
 */
export function standingSteps(group: WorkGroup, isLast: boolean): readonly ProcessStep[] {
  const steps = stepsOf(group);
  return isLast || steps.some((step) => step.kind !== "thinking") ? steps : NONE;
}

/** Without the thoughts at its end: a step may still come of them, and until then the line of what the turn is at has them. */
export function withoutOpenThought(group: WorkGroup): WorkGroup {
  const end = group.steps.findLastIndex((step) => step.kind !== "thinking") + 1;
  return end === group.steps.length ? group : { ...group, steps: group.steps.slice(0, end) };
}

/** Whether two values of a step or of words say the same: the turn is put together anew with each entry and each letter. */
function isSame(a: unknown, b: unknown, deep = 3): boolean {
  if (Object.is(a, b)) return true;
  if (deep === 0 || typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => key in b && isSame(Reflect.get(a, key), Reflect.get(b, key), deep - 1));
}

/** `groups`, with the very objects of `before` for what has not changed, so that only what has is drawn again. */
export function asBefore(before: readonly WorkGroup[], groups: readonly WorkGroup[]): readonly WorkGroup[] {
  const known = new Map(before.map((group) => [group.key, group]));
  return groups.map((group) => {
    const was = known.get(group.key);
    if (!was) return group;
    const words = isSame(was.words, group.words) ? was.words : group.words;
    const steps = group.steps.map((step, i) => (isSame(was.steps[i], step) ? was.steps[i]! : step));
    const isAll = steps.length === was.steps.length && steps.every((step, i) => step === was.steps[i]);
    return isAll && words === was.words && group.at === was.at ? was : { ...group, steps: isAll ? was.steps : steps, ...(words ? { words } : {}) };
  });
}

export interface FoldedTurn {
  /** It did something that goes into its head. Words alone have none. */
  readonly hasWork: boolean;
  /** The group whose words stand under the head: the answer, else the last thing it said. */
  readonly kept?: string;
  /** They are its answer. */
  readonly answered: boolean;
}

/**
 * What stands of a turn that is over while its head is closed. Which words are its answer, the server says (`TurnReply`).
 *
 * A turn can be over without one: it gave way to its person's next message, or ended on a card for them. The last thing
 * it said then stays out, as nothing else tells what it was doing. Not of one that was `stopped`: that is said on the head.
 */
export function foldedTurn(groups: readonly WorkGroup[], reply: TurnReply | undefined, stopped: boolean): FoldedTurn {
  // That its memory was organized is no work of the turn's.
  const hasWork = groups.some((group) => group.steps.some((step) => step.kind !== "organized"));
  const answered = reply?.done === true;
  const kept = reply && (answered || !stopped) ? groups.find((group) => group.key === reply.from)?.key : undefined;
  return { hasWork, ...(kept === undefined ? {} : { kept }), answered: answered && kept !== undefined };
}

/**
 * The turns before the one at work that are of the same run, back to the last that has its answer: their person wrote
 * while it was at work, and all of it stays to be seen until the run is over. `last`: the newest message of each.
 */
export function turnsGoingOn(
  turns: readonly { readonly id: string; readonly last: { readonly seq: number; readonly turn?: string; readonly reply?: TurnReply } }[],
  live: { readonly id?: string; readonly after?: number },
): ReadonlySet<string> {
  const before = turns.filter(({ last }) => live.id === undefined || last.turn !== live.id);
  const from = before.findLastIndex(({ last }) => live.after === undefined || last.seq <= live.after || last.reply?.done);
  return new Set(before.slice(from + 1).map(({ id }) => id));
}

/** What came after the answer without being work of the turn's goes before it: nothing stands under the last words. */
export function answerLast(groups: readonly WorkGroup[], answer: string): readonly WorkGroup[] {
  const last = groups.at(-1);
  if (last?.key !== answer || last.steps.length === 0) return groups;
  return [...groups.slice(0, -1), { key: `after:${last.key}`, at: last.at, steps: last.steps }, { ...last, steps: [] }];
}

/** Doing something else for less than this, the line still says the step before: most of it is over sooner. */
const SAYS_AFTER_MS = 500;

/** What the line of the last group says while the turn goes on. */
export type NowLine =
  /** `others`: how many more run at the same time. */
  | { readonly is: "step"; readonly step: ToolStep; readonly others: number }
  /** A step that is being written. Which one is not known from its first letter on. */
  | { readonly is: "writing"; readonly step?: StepLabel }
  /** `part`: the thought, when it lets one be read. */
  | { readonly is: "thinking"; readonly part?: string }
  | { readonly is: "organizing"; readonly overflow: boolean }
  | { readonly is: "retrying"; readonly attempt: number; readonly of: number };

/**
 * What the turn is at, in the one line there is for it. None where the head says it (it waits for its person), or the
 * words themselves. `changesIn`: after how long it is another, with nothing new from the server.
 */
export function nowLine({ now, steps }: LiveTurn, group: WorkGroup | undefined, at: number): { readonly line?: NowLine; readonly changesIn?: number } {
  const tools = (group?.steps ?? []).filter(isTool);
  const before = tools.at(-1);
  const waits = SAYS_AFTER_MS - (at - now.since);
  const soon = (line: NowLine) => (before && waits > 0 ? { line: { is: "step" as const, step: before, others: 0 }, changesIn: waits } : { line });
  switch (now.is) {
    case "thinking":
      return soon({ is: "thinking", ...(now.part === undefined ? {} : { part: now.part }) });
    case "writing":
      return now.step ? { line: { is: "writing", step: now.step } } : soon({ is: "writing" });
    case "working": {
      // Calls of one message may have to wait for each other.
      const runs = now.calls.filter((id) => steps[id]?.is === "runs");
      const calls = runs.length > 0 ? runs : now.calls.slice(0, 1);
      const step = tools.findLast(({ id }) => calls.includes(id));
      return step ? { line: { is: "step", step, others: calls.length - 1 } } : {};
    }
    case "organizing":
      return { line: { is: "organizing", overflow: now.reason === "overflow" } };
    case "retrying":
      return { line: { is: "retrying", attempt: now.attempt, of: now.of } };
    case "starting":
    case "saying":
    case "asking":
    case "stopping":
    case "closing":
      return {};
  }
}
