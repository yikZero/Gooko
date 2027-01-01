// One assistant turn put together from its stored entries, their tool results and what the server says of it while it goes
// on: the steps (thoughts, tool calls with their state and time), what it said, how it stopped, its to-do line. Pure and
// React-free: AssistantTurnItem (views/Conversation.tsx) only calls it, and test/turn-assembly.test.ts runs it over
// test/fixtures/turn-assembly.json, the cases every app's turn must match.

import type { AnswerItem, EntryStop, FileObject, ProjectedEntry, TurnReply } from "../../../src/protocol.ts";
import type { LivePart, LiveTurn } from "../../../src/shared/live-turn.ts";
import { latestReceipts, type ToolReceipt } from "../../../src/shared/receipts.ts";
import type { StepKind } from "../../../src/shared/step-kind.ts";
import type { ToolStep } from "../../../src/shared/tool-step.ts";
import type { AskQuestion } from "./decisions.ts";
import type { NestedCalls } from "./toolSummary.ts";
import { collectCallImages, shownInAnswer } from "./views/conversation/toolImages.ts";
import type { TriggerTimelineItem } from "./views/conversation/triggerLinking.ts";
import type { TriggerView } from "./views/conversation/triggerWords.ts";

type ProjectedAssistantEntry = Extract<ProjectedEntry, { readonly kind: "assistant" }>;
type ProjectedToolResultEntry = Extract<ProjectedEntry, { readonly kind: "tool_result" }>;
/** The conversation was organized into memory while the turn went on: a step of it. */
export type TurnCompaction = Extract<ProjectedEntry, { readonly kind: "compaction" }>;

export interface ProcessImage {
  readonly key: string;
  readonly file: FileObject;
  readonly source: "inline" | "path";
}

interface Thought {
  readonly text: string;
  /** How long the thinking took, as the server worked it out (`assistant.thinkingMs`). */
  readonly duration?: number;
}

export type ProcessStep =
  | {
      kind: "organized";
      key: string;
      /** What was carried forward. */
      summary: string;
    }
  | {
      kind: "trigger";
      key: string;
      trigger: TriggerView;
    }
  /** A thought no step came of, or none yet. */
  | ({ kind: "thinking"; key: string } & Thought)
  | {
      kind: "tool";
      key: string;
      id: string;
      name: string;
      args: unknown;
      /** How the row reads, as the server worded it (verb, target, risks…). */
      label: ToolStep;
      /** What it counts as among others, and the file it is of (`src/shared/step-kind.ts`). */
      counts?: StepKind;
      file?: string;
      status: "running" | "success" | "error";
      result?: string;
      error?: string;
      /** By the server's clock. */
      startedAt?: number;
      duration?: number;
      /** It has not started: the computer has no room for it yet. */
      waitsForRoom?: true;
      /** What was thought before it, since the step before. */
      thought?: Thought;
      /** Broken off by a stop or a restart rather than failing on its own. */
      interrupted?: boolean;
      /** The calls it made to other tools (a codemode script's), shown in its details. */
      nested?: NestedCalls;
      /** The pictures it made or read, shown under its row (`visibleTurnSegments` takes out what the answer embeds). */
      images?: readonly ProcessImage[];
    };

/** Words go by the id of their first part, which the server keeps from their first letter on. */
export type TurnSegment =
  { kind: "process"; key: string; steps: ProcessStep[] } | { kind: "text"; key: string; text: string; files?: Readonly<Record<string, FileObject>> };

/**
 * A turn's segments as its parts come, in order: steps gather until a text closes them, and a text right after a text
 * joins it. The stored parts go through one, then what is being written through another that starts where the stored ones
 * ended (`after`) and leaves what they made as it is: the same rule places both.
 */
class TurnSegments {
  #segments: TurnSegment[];
  /** Still the stored turn's own array: copied before the first change. */
  #isShared: boolean;
  /** A card stands before the segment of this number: what comes after it does not join what came before. */
  #card: number | undefined;

  constructor(after?: Pick<TurnBase, "segments" | "cardAt">) {
    this.#segments = after?.segments ?? [];
    this.#isShared = after !== undefined;
    this.#card = after?.cardAt;
  }

  get all(): TurnSegment[] {
    return this.#segments;
  }

  get cardAt(): number | undefined {
    return this.#card;
  }

  step(step: ProcessStep): void {
    const last = this.#joined();
    if (last?.kind === "process") this.#put({ ...last, steps: [...last.steps, step] }, true);
    else this.#put({ kind: "process", key: `steps:${step.key}`, steps: [step] });
  }

  text(key: string, text: string, files?: Readonly<Record<string, FileObject>>): void {
    const last = this.#joined();
    // Keys in `files` are content-addressed SHA-256 IDs so consecutive text segments never clash. A blank line between
    // the pieces: each is a paragraph of its own, and a single line break would run the next into the last one's.
    if (last?.kind === "text") this.#put({ ...last, text: `${last.text}\n\n${text}`, ...(files ? { files: { ...last.files, ...files } } : {}) }, true);
    else this.#put({ kind: "text", key, text, files });
  }

  /** A card its person is asked with: how many segments come before it. */
  card(): number {
    this.#card = this.#segments.length;
    return this.#card;
  }

  /** The segment that what comes next may join. */
  #joined(): TurnSegment | undefined {
    return this.#card === this.#segments.length ? undefined : this.#segments.at(-1);
  }

  #put(segment: TurnSegment, inPlace = false): void {
    if (this.#isShared) this.#segments = [...this.#segments];
    this.#isShared = false;
    if (inPlace) this.#segments[this.#segments.length - 1] = segment;
    else this.#segments.push(segment);
  }
}

export interface TurnBaseInput {
  readonly entries: readonly ProjectedAssistantEntry[];
  readonly results: ReadonlyMap<string, ProjectedToolResultEntry>;
  /** The turn goes on: what its steps without a result do. One that is in neither does not run (`LiveTurn.steps`). */
  readonly steps?: LiveTurn["steps"];
  /** System wake-ups folded into this turn's head. */
  readonly triggers?: readonly TriggerTimelineItem[];
  /** The compactions that came by themselves while it went on, in order. */
  readonly compactions?: readonly TurnCompaction[];
}

/** A card its person answered while the turn waited on it (`tool_result.answers`); `at`: how many segments come before it. */
export interface AnsweredCard {
  readonly callId: string;
  readonly at: number;
  readonly questions: readonly AskQuestion[];
  readonly answers: readonly AnswerItem[];
}

/** How a turn ended that did not come to its end. `cut`: its last steps never got a result. */
export type TurnStop = EntryStop | { readonly kind: "cut" };

/** What the stored entries of a turn come to, before what is being written is added. */
export interface TurnBase {
  readonly segments: TurnSegment[];
  /** Before which of them its last card stands, answered or not. */
  readonly cardAt: number | undefined;
  /** Files the answer's Markdown embeds itself: the same picture from a tool is hidden. */
  readonly embeddedFileIds: ReadonlySet<string>;
  readonly embeddedSourcePaths: ReadonlySet<string>;
  readonly turnFiles: Readonly<Record<string, FileObject>>;
  /** `ask_user` calls that asked something, shown as cards instead of steps. */
  readonly askedBatches: { callId: string; questions: AskQuestion[] }[];
  /** Those of them that were answered in the turn, in order. */
  readonly answeredInTurn: readonly AnsweredCard[];
  /** What the turn's calls changed for good, one for each thing changed. */
  readonly receipts: readonly ToolReceipt[];
  readonly stopNote: TurnStop | undefined;
  readonly todo: string | undefined;
  /** How long the turn has taken, as its last message or result says (`turnMs`, worked out by the server). */
  readonly turnMs: number | undefined;
  /** Which of its words stand for it, as its last message or result says. */
  readonly reply: TurnReply | undefined;
  /** When its last message was stored. */
  readonly repliedAt: number | undefined;
}

export function assembleTurnBase({ entries, results, steps, triggers, compactions = [] }: TurnBaseInput): TurnBase {
  const run = new TurnSegments();
  // Files embedded via `![](gooko://files/<id>)` in this turn's Markdown: tool images already shown there are hidden.
  const embeddedFileIds = new Set<string>();
  const embeddedSourcePaths = new Set<string>();
  const turnFiles: Record<string, FileObject> = {};
  for (const trig of triggers ?? []) run.step({ kind: "trigger", key: `trig-${trig.id}`, trigger: trig.entry });
  const seenImagePaths = new Set<string>();
  const receipts: ToolReceipt[] = [];
  const askedBatches: { callId: string; questions: AskQuestion[] }[] = [];
  const answeredInTurn: AnsweredCard[] = [];
  let stop: EntryStop | undefined;
  let isCut = false;
  let last: ProjectedAssistantEntry | ProjectedToolResultEntry | undefined;
  let repliedAt: number | undefined;
  /** The thoughts a step came of, which are told with it. */
  const led = new Set(entries.flatMap(({ parts }) => parts.flatMap((part) => (part.type === "tool_call" ? (part.thoughts ?? []) : []))));
  const thoughts = new Map<string, Thought>();

  let organized = 0;
  const organizedBefore = (seq: number) => {
    for (; organized < compactions.length && compactions[organized]!.seq < seq; organized++) {
      const { id, summary } = compactions[organized]!;
      run.step({ kind: "organized", key: id, summary });
    }
  };

  for (const entry of entries) {
    organizedBefore(entry.seq);
    const storedAt = entry.timestamp;
    if (!last || entry.seq > last.seq) last = entry;
    // The message's thinking time is its first thought's.
    let took = entry.thinkingMs;
    if (storedAt !== undefined && Number.isFinite(storedAt)) repliedAt = storedAt;
    stop = entry.stop;
    isCut = false;
    for (const [i, part] of entry.parts.entries()) {
      if (part.type === "tool_call") {
        const result = results.get(part.callId);
        if (result && result.seq > last.seq) last = result;
        if (result?.receipt) receipts.push(result.receipt);
        if (part.name === "ask_user" && part.questions?.length && !result?.isError) {
          askedBatches.push({ callId: part.callId, questions: [...part.questions] });
          const at = run.card();
          if (result?.answers?.length) answeredInTurn.push({ callId: part.callId, at, questions: part.questions, answers: result.answers });
          continue;
        }
        const live = steps?.[part.callId];
        const isBroken = result ? result.ended === "stopped" || result.ended === "cut" : !live;
        if (!result && !live) isCut = true;
        const images = collectCallImages(part, results, seenImagePaths);
        const before = (part.thoughts ?? []).flatMap((id) => thoughts.get(id) ?? []);
        const thoughtMs = before.reduce((ms, { duration = 0 }) => ms + duration, 0);
        run.step({
          kind: "tool",
          key: part.callId,
          id: part.callId,
          name: part.name,
          args: part.args,
          label: part.step,
          ...(part.kind ? { counts: part.kind } : {}),
          ...(part.file ? { file: part.file } : {}),
          status: result ? (result.isError ? "error" : "success") : live ? "running" : "error",
          result: result?.output ?? live?.tail,
          startedAt: live ? live.startedAt : storedAt,
          duration: result?.durationMs,
          ...(live?.waitsForRoom && !result ? { waitsForRoom: true } : {}),
          ...(before.length > 0
            ? { thought: { text: before.map(({ text }) => text.trim()).join("\n\n"), ...(thoughtMs > 0 ? { duration: thoughtMs } : {}) } }
            : {}),
          nested: result?.nestedCalls,
          interrupted: isBroken || undefined,
          ...(images.length > 0 ? { images } : {}),
        });
        continue;
      }
      if (!part.text.trim()) continue;
      const id = part.id ?? `${entry.id}:${i}`;
      if (part.type === "thinking") {
        const thought: Thought = { text: part.text, ...(took !== undefined ? { duration: took } : {}) };
        took = undefined;
        if (led.has(id)) thoughts.set(id, thought);
        else run.step({ kind: "thinking", key: id, ...thought });
        continue;
      }
      if (entry.files) Object.assign(turnFiles, entry.files);
      for (const fileId of entry.embeddedFileIds ?? []) {
        embeddedFileIds.add(fileId);
        const srcPath = entry.files?.[fileId]?.sourcePath;
        if (srcPath) embeddedSourcePaths.add(srcPath);
      }
      run.text(id, part.text, entry.files);
    }
  }
  organizedBefore(Number.POSITIVE_INFINITY);

  return {
    segments: run.all,
    cardAt: run.cardAt,
    embeddedFileIds,
    embeddedSourcePaths,
    turnFiles,
    askedBatches,
    answeredInTurn,
    receipts: latestReceipts(receipts),
    stopNote: stop ?? (isCut ? { kind: "cut" } : undefined),
    // The last message of the turn says whose turn it is: one that follows without a line clears the line before it.
    todo: entries.at(-1)?.todo,
    turnMs: last?.turnMs,
    reply: last?.reply,
    repliedAt,
  };
}

/** The turn's segments with the message that is being written after the stored ones. */
export function withWritten(base: TurnBase, parts: readonly LivePart[] = []): readonly TurnSegment[] {
  if (parts.length === 0) return base.segments;
  const run = new TurnSegments(base);
  for (const { type, id, text } of parts) {
    if (type === "thinking") run.step({ kind: "thinking", key: id, text });
    else run.text(id, text);
  }
  return run.all;
}

/** The segments as shown: each call with only the pictures the answer's Markdown does not embed itself (the same objects when none goes). */
export function visibleTurnSegments(base: Pick<TurnBase, "embeddedFileIds" | "embeddedSourcePaths">, segments: readonly TurnSegment[]): readonly TurnSegment[] {
  const { embeddedFileIds, embeddedSourcePaths } = base;
  if (embeddedFileIds.size === 0) return segments;
  return segments.map((seg) => {
    if (seg.kind !== "process") return seg;
    let changed = false;
    const steps = seg.steps.map((step) => {
      if (step.kind !== "tool" || !step.images) return step;
      const images = step.images.filter((image) => !shownInAnswer(image, embeddedFileIds, embeddedSourcePaths));
      if (images.length === step.images.length) return step;
      changed = true;
      return { ...step, images: images.length > 0 ? images : undefined };
    });
    return changed ? { ...seg, steps } : seg;
  });
}
