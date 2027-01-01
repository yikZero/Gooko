// What an app does with the frames of a conversation it has open: keeps the entries by
// seq, applies the operations, and reads the facts off. No clock, no order of arrival, nothing of what it showed before.
// test/fixtures/turn-scenes.json holds what comes of this for every frame of every scene, and both apps to it.
import { applyImmutable } from "@earendil-works/chord/delta";
import type { Dock, ProjectedEntry, ServerMessage, TurnReply } from "../src/protocol.ts";
import type { LiveStep, LiveTurn, NowIs, TurnClock } from "../src/shared/live-turn.ts";

export interface TurnView {
  readonly entries: readonly ProjectedEntry[];
  readonly turn?: LiveTurn | undefined;
}

/** Whether the turn that went on is over with this frame, and all of it stored. */
export const endsTurn = (frame: ServerMessage): boolean => frame.t === "turn" && frame.ops?.at(-1)?.[0] === "r" && frame.ops.at(-1)?.[1] === null;

export const NOTHING: TurnView = { entries: [], turn: undefined };

export function take(view: TurnView, frame: ServerMessage): TurnView {
  switch (frame.t) {
    case "snapshot":
      return { entries: frame.entries, turn: frame.turn };
    case "entry_updated":
      return { ...view, entries: view.entries.map((entry) => (entry.seq === frame.entry.seq ? frame.entry : entry)) };
    case "turn": {
      const turn = frame.ops ? ((applyImmutable((view.turn ?? null) as never, frame.ops) as LiveTurn | null) ?? undefined) : view.turn;
      return { entries: [...view.entries, ...(frame.entries ?? [])], turn };
    }
    default:
      return view;
  }
}

/**
 * What came by on the screen of an app that has the conversation open. `began` and `ended`: a run, which holds more than
 * one turn when its person wrote meanwhile. `runs`, `printed`, `over`: a step, `text` its name or its last line.
 */
export interface Seen {
  readonly is: "began" | "ended" | "runs" | "printed" | "over" | "said" | "organizes" | "organized" | "retries";
  readonly text: string;
  /** With which frame. */
  readonly at: number;
}

export class TurnLog {
  readonly frames: ServerMessage[] = [];
  readonly docks: Dock[] = [];
  readonly seen: Seen[] = [];
  /** All it was at, one after the other. */
  readonly nows: NowIs[] = [];
  view: TurnView = NOTHING;
  #run: number | undefined;
  #now: string | undefined;
  #organizes = false;
  readonly #parts = new Map<string, string>();
  readonly #tails = new Map<string, string>();
  readonly #ran = new Set<string>();
  readonly #over = new Set<string>();

  take(frame: ServerMessage): void {
    this.frames.push(frame);
    if ("dock" in frame && frame.dock) this.docks.push(frame.dock);
    const before = this.view;
    this.view = take(before, frame);
    const { turn, entries } = this.view;
    for (const { parts } of this.#answers(before)) for (const part of parts) if (part.type !== "tool_call" && part.id) this.#said(part.id, part.text);
    for (const part of turn?.answer?.parts ?? []) this.#said(part.id, part.text);
    for (const [callId, step] of Object.entries(turn?.steps ?? {})) {
      if (step.is !== "waits") this.#once(this.#ran, "runs", callId);
      if (step.tail !== undefined && this.#tails.get(callId) !== step.tail) this.#say("printed", step.tail);
      if (step.tail !== undefined) this.#tails.set(callId, step.tail);
      if (step.is === "over") this.#once(this.#over, "over", callId);
    }
    for (const entry of entries) {
      if (entry.kind !== "tool_result") continue;
      this.#once(this.#ran, "runs", entry.callId);
      this.#once(this.#over, "over", entry.callId);
    }
    this.#goesOn(turn);
  }

  of(is: Seen["is"], from = 0): readonly Seen[] {
    return this.seen.filter((one) => one.is === is && one.at >= from);
  }

  #say(is: Seen["is"], text = ""): void {
    this.seen.push({ is, text, at: this.frames.length - 1 });
  }

  #once(known: Set<string>, is: Seen["is"], id: string): void {
    if (known.has(id)) return;
    known.add(id);
    this.#say(is, id);
  }

  #answers(before: TurnView) {
    const known = new Set(before.entries.map(({ seq }) => seq));
    return this.view.entries.flatMap((entry) => (entry.kind === "assistant" && !known.has(entry.seq) ? [entry] : []));
  }

  #said(id: string, text: string): void {
    const known = this.#parts.get(id) ?? "";
    if (known.startsWith(text)) return;
    this.#parts.set(id, text);
    this.#say("said", text.startsWith(known) ? text.slice(known.length) : text);
  }

  #goesOn(turn: LiveTurn | undefined): void {
    const { since: _, ...now } = turn?.now ?? { is: "-" };
    const words = wordsOf(now);
    if (words !== this.#now) {
      if (this.#organizes && turn?.now.is !== "organizing") this.#say("organized");
      this.#organizes = turn?.now.is === "organizing";
      if (turn) this.nows.push(turn.now);
      if (turn?.now.is === "organizing") this.#say("organizes", turn.now.reason);
      if (turn?.now.is === "retrying") this.#say("retries", turn.now.error);
      this.#now = words;
    }
    // Nothing of a run is stored yet: it is the one that begins.
    const run = turn && (turn.after ?? (turn.id === undefined ? undefined : this.#run));
    if (run === this.#run) return;
    if (this.#run !== undefined) this.#say("ended");
    if (run !== undefined) this.#say("began");
    this.#run = run;
  }
}

/** `asks`: a question put to its person that has no answer. */
export type StepState = "waits" | "runs" | "over" | "done" | "failed" | "stopped" | "cut" | "asks";

export type TurnItem =
  | { readonly is: "asked"; readonly text: string; readonly answersTo?: string }
  | { readonly is: "woken" | "organized" | "noticed" }
  | { readonly is: "text" | "thinking"; readonly id: string; readonly text: string }
  | {
      readonly is: "step";
      readonly id: string;
      readonly name: string;
      readonly state: StepState;
      readonly thoughts: readonly string[];
      readonly kind?: string;
      readonly file?: string;
    };

export interface TurnFacts {
  readonly id: string;
  readonly items: readonly TurnItem[];
  readonly ms?: number;
  readonly reply?: TurnReply;
  readonly stop?: string;
}

/** What both apps have to agree on. How it is drawn is each app's own. */
export interface Facts {
  readonly now: (NowIs & { readonly since: number }) | null;
  readonly turn: string | null;
  readonly clock: TurnClock | null;
  readonly turns: readonly TurnFacts[];
}

/** A turn no entry of is stored yet. */
const UNNAMED = "new";

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

export function facts({ entries, turn }: TurnView): Facts {
  const results = new Map(entries.flatMap((entry) => (entry.kind === "tool_result" ? [[entry.callId, entry]] : [])));
  const turns: (Mutable<Omit<TurnFacts, "items">> & { items: TurnItem[] })[] = [];
  const of = (id: string) => {
    const known = turns.find((one) => one.id === id);
    if (known) return known;
    const made = { id, items: [] };
    turns.push(made);
    return made as (typeof turns)[number];
  };
  const stateOf = (callId: string, live: LiveStep | undefined, asks: boolean): StepState => {
    const result = results.get(callId);
    if (result) return result.ended ?? "done";
    return live?.is ?? (asks ? "asks" : "cut");
  };
  for (const entry of entries) {
    if (entry.kind === "hidden" || entry.turn === undefined) continue;
    const into = of(entry.turn);
    if (entry.kind === "user") into.items.push({ is: "asked", text: entry.text, ...(entry.answersTo ? { answersTo: entry.answersTo } : {}) });
    if (entry.kind === "trigger") into.items.push({ is: "woken" });
    if (entry.kind === "notice") into.items.push({ is: "noticed" });
    if (entry.kind === "compaction") into.items.push({ is: "organized" });
    if (entry.kind !== "assistant" && entry.kind !== "tool_result") continue;
    if (entry.turnMs !== undefined) into.ms = entry.turnMs;
    if (entry.reply) into.reply = entry.reply;
    if (entry.kind !== "assistant") continue;
    for (const part of entry.parts) {
      if (part.type !== "tool_call") {
        into.items.push({ is: part.type, id: part.id ?? "", text: part.text });
        continue;
      }
      into.items.push({
        is: "step",
        id: part.callId,
        name: part.name,
        state: stateOf(part.callId, turn?.steps[part.callId], Boolean(part.questions?.length)),
        thoughts: part.thoughts ?? [],
        ...(part.kind ? { kind: part.kind } : {}),
        ...(part.file ? { file: part.file } : {}),
      });
    }
    if (entry.stop) into.stop = entry.stop.kind;
    else delete into.stop;
  }
  // A try that failed is no end while the turn goes on.
  if (turn?.id) delete turns.find(({ id }) => id === turn.id)?.stop;
  for (const part of turn?.answer?.parts ?? []) of(turn?.id ?? UNNAMED).items.push({ is: part.type, id: part.id, text: part.text });
  return { now: turn?.now ?? null, turn: turn?.id ?? null, clock: turn?.clock ?? null, turns };
}

/** The same words for the same facts, whatever order their fields came in. */
export function wordsOf(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v,
  );
}

/** How far the clock of a turn may be off what it says later, beside how late it was told of what happened (`#late`). */
const CLOCK_MS = 400;

const RANK: Readonly<Record<StepState, number>> = { waits: 0, asks: 1, runs: 1, over: 2, done: 3, failed: 3, stopped: 3, cut: 3 };

type Shown = TurnItem & { readonly turn: string };

/** An app that has the conversation open from its first frame on, and everything that must hold for it at each. */
export class TurnWatch {
  view: TurnView = NOTHING;
  readonly problems: string[] = [];
  /** What it was doing, one after the other. */
  readonly nows: string[] = [];
  readonly #fresh: () => ServerMessage;
  #before: readonly Shown[] = [];
  #seq: number | undefined;
  #frames = 0;
  /** What the clock of the turn that goes on showed last. */
  #clock: { readonly turn: string | null; readonly ms: number } | undefined;

  /** The longest it took from when something was stored by the agent until it was told (ms): until then the clock could not know of it. */
  #late = 0;
  /** The turns that had an end or an answer while nothing went on. */
  readonly #ended = new Set<string>();
  /** The part or the step being written that it is at, and all it has been at. */
  #at: string | undefined;
  readonly #been = new Set<string>();

  /** `fresh`: what an app gets that opens the conversation at this moment. */
  constructor(fresh: () => ServerMessage) {
    this.#fresh = fresh;
  }

  take(frame: ServerMessage): Facts {
    this.#frames += 1;
    this.#count(frame);
    const at = "now" in frame && typeof frame.now === "number" ? frame.now : Date.now();
    if (frame.t === "turn") for (const { timestamp = at } of frame.entries ?? []) this.#late = Math.max(this.#late, at - timestamp);
    this.view = take(this.view, frame);
    const now = facts(this.view);
    if (this.nows.at(-1) !== (now.now?.is ?? "-")) this.nows.push(now.now?.is ?? "-");
    this.#same(now, facts(take(NOTHING, this.#fresh())), "an app that opens it now sees something else");
    const shown = now.turns.flatMap((turn) => turn.items.map((item): Shown => ({ ...item, turn: turn.id })));
    this.#stays(shown, now);
    this.#times(now, at);
    this.#goesOn();
    this.#isNew(now);
    this.#before = shown;
    return now;
  }

  /** What was shown as it went on is what is shown when the conversation is opened later. */
  reopened(): void {
    this.#same(facts(this.view), facts(take(NOTHING, this.#fresh())), "opened later it is something else");
  }

  #say(problem: string): void {
    this.problems.push(`#${this.#frames} (${this.nows.at(-1)}) ${problem}`);
  }

  /** Each frame follows the one before it, or an app would ask for everything again. */
  #count(frame: ServerMessage): void {
    if (!("seq" in frame) || !("epoch" in frame)) return;
    if (frame.t !== "snapshot" && this.#seq !== undefined && frame.seq !== this.#seq + 1) this.#say(`frame ${frame.seq} after ${this.#seq}`);
    this.#seq = frame.seq;
  }

  /** A part that is thought or said, or a step that is written, is not gone back to once something else was. */
  #goesOn(): void {
    const now = this.view.turn?.now;
    const id = now && ("part" in now ? now.part : now.is === "writing" ? now.callId : undefined);
    if (id === this.#at) return;
    if (id !== undefined && this.#been.has(id)) this.#say(`it went back to ${id}`);
    if (id !== undefined) this.#been.add(id);
    this.#at = id;
  }

  /** What goes on is a turn of its own, never one that was over. One that put a question last is not: it goes on from the answer. */
  #isNew({ now, turn, turns }: Facts): void {
    const asks = (last: TurnItem | undefined) => last?.is === "step" && last.name === "ask_user";
    if (!now) for (const { id, items, reply, stop } of turns) if ((reply?.done || stop) && !asks(items.at(-1))) this.#ended.add(id);
    if (!now || turn === null || !this.#ended.has(turn)) return;
    this.#say(`a turn that was over is at work again: ${turn}`);
    this.#ended.delete(turn);
  }

  /** The clock of a turn never goes back, and stands at what the turn is said to have taken. */
  #times({ clock, turn, turns }: Facts, at: number): void {
    const before = this.#clock;
    this.#clock = clock ? { turn, ms: "ms" in clock ? clock.ms : at - clock.since } : undefined;
    if (!before) return;
    if (this.#clock) {
      if ((before.turn === null || before.turn === turn) && this.#clock.ms < before.ms - (CLOCK_MS + this.#late))
        this.#say(`its clock went back from ${before.ms} to ${this.#clock.ms}`);
      return;
    }
    const took = turns.find(({ id }) => id === before.turn)?.ms;
    if (took !== undefined && Math.abs(took - before.ms) > CLOCK_MS + this.#late) this.#say(`it took ${took} ms, and its clock stood at ${before.ms}`);
    this.#late = 0;
  }

  #hasResult(id: string): boolean {
    return this.view.entries.some((entry) => entry.kind === "tool_result" && entry.callId === id);
  }

  /** A snapshot starts where a turn does, so turns before it are not compared. */
  #same(here: Facts, there: Facts, problem: string): void {
    const first = there.turns[0]?.id;
    const from = here.turns.findIndex(({ id }) => id === first);
    const known = { ...here, turns: from < 0 ? here.turns : here.turns.slice(from) };
    if (wordsOf(known) !== wordsOf(there)) this.#say(`${problem}\n    here  ${wordsOf(known)}\n    there ${wordsOf(there)}`);
  }

  #stays(shown: readonly Shown[], now: Facts): void {
    const ids = shown.flatMap((item) => ("id" in item ? [item.id] : []));
    if (new Set(ids).size !== ids.length) this.#say(`something stands twice: ${ids.join(" ")}`);
    for (const old of this.#before) {
      if (!("id" in old)) continue;
      const kept = shown.find((item) => "id" in item && item.id === old.id);
      if (!kept) {
        // An answer whose agent died was never stored: the model, which is not shown it, writes it anew.
        if (now.now?.is !== "starting" && now.now !== null) this.#say(`gone: ${wordsOf(old)}`);
        continue;
      }
      if (old.turn !== UNNAMED && kept.turn !== old.turn) this.#say(`moved to another turn: ${old.id} from ${old.turn} to ${kept.turn}`);
      if (old.is === "step" && kept.is === "step" && RANK[kept.state] < RANK[old.state]) this.#say(`${old.name} went back from ${old.state} to ${kept.state}`);
      if ("text" in old && "text" in kept && !kept.text.startsWith(old.text.trimEnd())) this.#say(`words changed: ${wordsOf(old)} to ${wordsOf(kept)}`);
    }
    const on = now.now;
    for (const item of shown)
      if (on && item.turn === now.turn && item.is === "step" && item.state === "cut" && !this.#hasResult(item.id))
        this.#say(`what ${item.name} does is not told`);
    const named = on?.is === "working" ? on.calls : on?.is === "asking" ? [on.callId] : on && "part" in on && on.part ? [on.part] : [];
    for (const id of named) if (!ids.includes(id)) this.#say(`it is at ${id}, which is nowhere to be seen`);
  }
}
