// What a turn did, as an outline: each thing the agent said, with the steps that came of it. Pure, so Node tests can
// run every case; components/TurnWork.tsx draws it.
import { safeSlice } from "../../../src/shared/message-format.ts";
import { groupStepRuns, visibleSteps } from "./toolSummary.ts";
import type { ProcessStep, TurnSegment } from "./turnAssembly.ts";
import { foldThoughts } from "./turnFolding.ts";

export type ToolStep = Extract<ProcessStep, { kind: "tool" }>;
type Thought = Extract<ProcessStep, { kind: "thinking" }>;
export type Words = Extract<TurnSegment, { kind: "text" }>;

/** One thing said and the steps that came after it. Steps before anything was said have a group without words. */
export interface WorkGroup {
  /** The key of its first segment. */
  readonly key: string;
  /** How many segments come before it. */
  readonly at: number;
  readonly words?: Words;
  /** The segments its steps are from. */
  readonly stepKeys: readonly string[];
  readonly steps: readonly ProcessStep[];
}

export const isTool = (step: ProcessStep | undefined): step is ToolStep => step?.kind === "tool";
export const isRunning = (step: ProcessStep): boolean => (isTool(step) ? step.status === "running" : step.kind === "organized" && step.running !== undefined);

type Draft = { -readonly [K in keyof WorkGroup]: WorkGroup[K] };

/** A thought goes to the step it led to, also across words said in between: that step's details open with it. */
function carryThoughts(groups: readonly Draft[]): void {
  for (const [i, from] of groups.entries()) {
    const to = groups[i + 1];
    const thought = from.steps.at(-1);
    const first = to?.steps[0];
    if (!to || thought?.kind !== "thinking" || thought.streaming || !isTool(first)) continue;
    const own = first.thought;
    const duration = (thought.duration ?? 0) + (own?.duration ?? 0);
    const text = [thought.text.trim(), own?.text].filter(Boolean).join("\n\n");
    from.steps = from.steps.slice(0, -1);
    to.steps = [{ ...first, thought: { text, ...(duration > 0 ? { duration } : {}) } }, ...to.steps.slice(1)];
  }
}

/** Preparation that worked (a tool looked up) is no step to tell of once something follows it. */
const isPreparation = (step: ProcessStep) => isTool(step) && step.status === "success" && !step.thought && !step.images && step.label.minor === true;

/** The turn's segments as its outline. `cards`: before which segments an answered card stands; what follows one is a group of its own. */
export function workGroups(segments: readonly TurnSegment[], cards: readonly number[] = []): readonly WorkGroup[] {
  const groups: Draft[] = [];
  for (const [at, seg] of segments.entries()) {
    const last = groups.at(-1);
    if (seg.kind === "text") groups.push({ key: seg.key, at, words: seg, stepKeys: [], steps: [] });
    else if (!last || cards.includes(at)) groups.push({ key: seg.key, at, stepKeys: [seg.key], steps: seg.steps });
    else {
      last.stepKeys = [...last.stepKeys, seg.key];
      last.steps = [...last.steps, ...seg.steps];
    }
  }
  for (const group of groups) group.steps = foldThoughts(group.steps) as ProcessStep[];
  carryThoughts(groups);
  for (const group of groups) {
    group.steps = group === groups.at(-1) ? visibleSteps(group.steps, isPreparation) : group.steps.filter((step) => !isPreparation(step));
  }
  // Nothing is left of one that was only the thought before the first words.
  return groups.filter((group) => group.words || group.steps.length > 0 || group === groups.at(-1));
}

/**
 * Over, a turn has its answer under the head and all it did in it. What was done after the answer without being work of
 * the turn's (its memory was organized) goes before the answer then: nothing stands under the last words.
 */
export function answeredGroups(groups: readonly WorkGroup[], answerKey: string): readonly WorkGroup[] {
  return groups.flatMap((group): readonly WorkGroup[] =>
    group.key !== answerKey || group.steps.length === 0
      ? [group]
      : [
          { key: `${group.key}-after`, at: group.at, stepKeys: group.stepKeys, steps: group.steps },
          { ...group, stepKeys: [], steps: [] },
        ],
  );
}

/** What of a group stands there while the head is closed: its words, and the line of the step it is on or ended with. */
export interface Standing {
  readonly words: boolean;
  readonly line: boolean;
}

/**
 * At work (or where it broke off) the latest thing said and the step it is on stand under the head; the rest is in it.
 * `underHead` is what went there by now (`foldedWhileLive`): a reader who scrolled up keeps what they read, and with it
 * the step under it.
 */
export function standingAtWork(groups: readonly WorkGroup[], underHead: ReadonlySet<string>): readonly Standing[] {
  return groups.map((group, i) => {
    const next = groups[i + 1];
    return {
      words: group.words !== undefined && !underHead.has(group.words.key),
      line: !next || (next.words !== undefined && group.stepKeys.some((key) => !underHead.has(key))),
    };
  });
}

/** Steps as the outline lists them: finished calls in a row are one line, what has its `own` line stands alone. */
export type WorkItem =
  { readonly kind: "run"; readonly key: string; readonly steps: readonly ToolStep[] } | { readonly kind: "step"; readonly step: ProcessStep };

export function workItems(steps: readonly ProcessStep[], own: (step: ProcessStep) => boolean = () => false): readonly WorkItem[] {
  const items: WorkItem[] = [];
  for (const step of steps) {
    const last = items.at(-1);
    if (!isTool(step) || isRunning(step) || own(step)) items.push({ kind: "step", step });
    else if (last?.kind === "run") items[items.length - 1] = { ...last, steps: [...last.steps, step] };
    else items.push({ kind: "run", key: step.key, steps: [step] });
  }
  return items;
}

/** The lines a run opens on: the same kind of step several times in a row is one. */
export const runRows = (steps: readonly ToolStep[]): readonly (readonly ToolStep[])[] =>
  groupStepRuns(steps, (step) => (step.status === "success" ? step.label.group : undefined)).map(({ items }) => items);

/** Nothing running for longer than this, and the line says that it thinks; for less the step before stays, if any. */
const THINKS_AFTER_MS = 2000;

export interface NowAt {
  /** The step the line says. None while it thinks. */
  readonly step?: ProcessStep;
  /** What else runs at the same time. */
  readonly others: readonly ToolStep[];
  /** It thinks, and has for a while. `text`: what it has thought so far. */
  readonly thinks?: { readonly since: number; readonly text: string };
}

/**
 * What a group is on: the step that runs, else the last one, or that it thinks about the next. `now`: of a turn at work.
 * `quietSince`: since when nothing has come of it that says by itself when it began, neither words nor a step (it writes
 * a long command).
 */
export function nowAt(group: WorkGroup | undefined, now?: number, quietSince?: number): NowAt {
  // What woke the turn is in its head.
  const steps = (group?.steps ?? []).filter((step) => step.kind !== "trigger");
  const last = steps.at(-1);
  const thought: Thought | undefined = last?.kind === "thinking" ? last : undefined;
  const done = steps.filter((step) => step.kind !== "thinking");
  const running = done.filter(isRunning);
  const step = running.at(-1) ?? done.at(-1);
  const others = running.filter((other): other is ToolStep => other !== step && isTool(other));
  if (now === undefined || running.length > 0) return { step, others };
  const began = thought ? thought.startedAt : isTool(last) && last.startedAt !== undefined ? last.startedAt + (last.duration ?? 0) : undefined;
  const since = began ?? quietSince;
  // What it thinks is told at once where no step stands.
  if (since === undefined || ((step || began === undefined) && now - since < THINKS_AFTER_MS)) return { step, others };
  return { others, thinks: { since, text: thought?.text.trim() ?? "" } };
}

/** What a thought goes by while it is open: its words. Its key is another once it is stored, and it is the step's it led to then. */
const thoughtId = (text: string): string => `thought:${safeSlice(text.trim(), 0, 80)}`;

/** What a step's line goes by when a person opened it where it stood; the first is its own. */
export const lineIds = (step: ProcessStep): readonly string[] =>
  step.kind === "thinking" ? [thoughtId(step.text)] : isTool(step) && step.thought ? [step.key, thoughtId(step.thought.text)] : [step.key];

/** Where a thought that was open while it was thought is found again: the line of the latest step that has it. */
export function thoughtLine(groups: readonly WorkGroup[], text: string): string | undefined {
  const thoughtOf = (step: ProcessStep) => (step.kind === "thinking" ? step.text : isTool(step) ? step.thought?.text : undefined);
  const wanted = text.trim();
  const step = wanted ? groups.flatMap((group) => group.steps).findLast((each) => thoughtOf(each)?.includes(wanted)) : undefined;
  return step && lineIds(step).at(-1);
}
