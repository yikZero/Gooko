// The turn that is going on, as one value: what every app draws of it beside the stored entries. Worked out in one place
// (`liveTurn`) from what the agent says (`AgentLive`, Durable's `pi.live` and the step its own run is at) and what only
// the server knows. Nothing in it is worked out again by an app.

import type { ToolStep } from "./tool-step.ts";

/** Whether its person has nothing more to wait for, though its run is not over: the apps show it as one that has ended. */
export const isAnswered = (turn: Pick<LiveTurn, "now"> | undefined): boolean => turn?.now.is === "closing" && turn.now.answered === true;

/** What is being done. Exactly one at a time, and since when (server clock). */
export type TurnNow = { readonly since: number } & NowIs;
export type NowIs =
  /** Taken, but not at work yet; `queued`: the computer has no room for its agent. */
  | { readonly is: "starting"; readonly queued?: true }
  /** The model is asked. `part`: the thought it writes, when it lets one be read. */
  | { readonly is: "thinking"; readonly part?: string }
  | { readonly is: "saying"; readonly part: string }
  /** It writes what a step is to do. `step`: which one, once what it wrote says so; its risks come with the call. */
  | { readonly is: "writing"; readonly callId: string; readonly name: string; readonly step?: ToolStep }
  | { readonly is: "working"; readonly calls: readonly string[] }
  | { readonly is: "asking"; readonly callId: string }
  | { readonly is: "organizing"; readonly reason: string }
  | { readonly is: "retrying"; readonly attempt: number; readonly of: number; readonly until: number; readonly error: string }
  | { readonly is: "stopping" }
  /** What is left is Gooko's own. `answered`: its answer is given and stored, so for its person the turn is over. */
  | { readonly is: "closing"; readonly answered?: true };

/** Going since `since`, or standing at `ms`. */
export type TurnClock = { readonly since: number } | { readonly ms: number };

/** `waits`: its turn among the calls of its message has not come. `over`: it is done, and its result comes with those before it. */
export interface LiveStep {
  readonly is: "waits" | "runs" | "over";
  readonly startedAt?: number;
  readonly tail?: string;
  readonly waitsForRoom?: true;
}

export type LivePart = { readonly type: "thinking" | "text"; readonly id: string; readonly text: string };

export interface LiveTurn {
  /** As on its entries (`turn`); none before the message it answers is stored. */
  readonly id?: string;
  /** The newest entry from before its run: what came after that is of the same run, also turns its person wrote after. */
  readonly after?: number;
  readonly clock: TurnClock;
  readonly now: TurnNow;
  /** The message being written. Its parts keep their ids once it is stored. */
  readonly answer?: { readonly at: number; readonly parts: readonly LivePart[] };
  /** The calls that have no result yet, by id. A call with neither a result nor a place here does not run. */
  readonly steps: Readonly<Record<string, LiveStep>>;
}

/** Where a run is. `between`: Durable has done what it was given, and what follows from that is being decided. */
export type RunStep = "preparing" | "answering" | "between" | "closing";

/** What the agent says: Durable's state as far as it is drawn, and its run's step. */
export interface AgentLive {
  /** Which of the agent's runs the rest is of, counted from 1. */
  readonly run?: number;
  /** None once that run is over. */
  readonly at?: RunStep;
  readonly organizing?: string;
  readonly retry?: { readonly attempt: number; readonly of: number; readonly until: number; readonly error: string };
  readonly answer?: { readonly at: number; readonly blocks: readonly AgentBlock[] };
  readonly calls?: readonly AgentCall[];
}
export type AgentBlock =
  | { readonly type: "thinking" | "text"; readonly text: string }
  | { readonly type: "toolCall"; readonly id: string; readonly name: string; readonly step?: ToolStep };
export interface AgentCall {
  readonly id: string;
  readonly name: string;
  readonly is: LiveStep["is"];
  readonly tail?: string;
  readonly waitsForRoom?: true;
}

export interface ServerFacts {
  readonly now: number;
  readonly before: LiveTurn | undefined;
  readonly id: string | undefined;
  /** As `LiveTurn.after`. */
  readonly after: number | undefined;
  /** When it began, later by as long as it waited for its person. None while that is not known: before its message is stored, and before the answer it goes on from is. */
  readonly since: number | undefined;
  /** How long it had taken at its last stored message. */
  readonly tookMs: number | undefined;
  readonly queued: boolean;
  /** Its memory is being organized, and why: in a run or without one. */
  readonly organizing: string | undefined;
  /** Its run is over for the agent, and is being stored. */
  readonly ends: boolean;
  readonly stopping: boolean;
  /** The last of it that is stored is its answer (`TurnReply.done`). */
  readonly answered: boolean;
  /** Whether the card of a call is open and the turn waits on it. */
  readonly waitsOn: (callId: string) => boolean;
  /** The steps of the turn's last message that have no result. */
  readonly unfinished: readonly string[];
  /** Tools that ask the person: their calls are no work of the agent's. */
  readonly asks: (tool: string) => boolean;
  readonly unshown: (tool: string) => boolean;
}

export const partId = (at: number, index: number) => `${at}:${index}`;

/** `agent`: what its agent says of this very run; none before it has. */
export function liveTurn(agent: AgentLive | undefined, f: ServerFacts): LiveTurn {
  const calls = (agent?.calls ?? []).filter((call) => !f.unshown(call.name));
  const answer = agent?.answer;
  const is = nowIs(agent, answer, calls, f);
  const same = f.before && key(f.before.now) === key(is);
  const now = { ...is, since: same ? f.before!.now.since : f.now } as TurnNow;
  const parts = answer?.blocks.flatMap((block, index): LivePart[] =>
    block.type === "toolCall" || !block.text.trim() ? [] : [{ type: block.type, id: partId(answer.at, index), text: block.text }],
  );
  const told = calls.map((call): [string, LiveStep] => [
    call.id,
    {
      is: call.is,
      ...(call.is === "waits" ? {} : { startedAt: f.before?.steps[call.id]?.startedAt ?? f.now }),
      ...(call.tail ? { tail: call.tail } : {}),
      ...(call.waitsForRoom ? { waitsForRoom: true as const } : {}),
    },
  ]);
  // An agent that is not up says nothing of them: they stand as they did until the next one goes on with them or ends them.
  const kept = f.unfinished.map((id): [string, LiveStep] => [id, f.before?.steps[id] ?? { is: "waits" }]);
  const steps = Object.fromEntries([...kept, ...told]);
  return {
    ...(f.id === undefined ? {} : { id: f.id }),
    ...(f.after === undefined ? {} : { after: f.after }),
    clock: clockOf(is, same ? f.before : undefined, f),
    now,
    ...(answer && parts?.length ? { answer: { at: answer.at, parts } } : {}),
    steps,
  };
}

/** `same`: the turn as it was, when it still does the same. */
function clockOf(is: NowIs, same: LiveTurn | undefined, { now, since, tookMs = 0 }: ServerFacts): TurnClock {
  if (since === undefined) return { ms: tookMs };
  // It stands while its person is waited for.
  if (is.is === "asking") return same && "ms" in same.clock ? same.clock : { ms: now - since };
  return is.is === "closing" && tookMs > 0 ? { ms: tookMs } : { since };
}

/** What makes it another thing that is being done: not a further step beside the one that runs, nor what is known of the one it writes. */
const key = (now: NowIs) => {
  const { since: _, calls: _calls, step: _step, ...rest } = now as TurnNow & { calls?: unknown; step?: unknown };
  return JSON.stringify(rest, Object.keys(rest).sort());
};

/** What a turn is said to be at until it is decided what follows (`between`), though it is over: its model is not asked
 *  again before that, so it does not think. */
const LASTS: ReadonlySet<NowIs["is"]> = new Set(["thinking", "saying", "writing", "working", "retrying", "organizing"]);

/** From the strongest: what a person has to know first. */
function nowIs(agent: AgentLive | undefined, answer: AgentLive["answer"], calls: readonly AgentCall[], f: ServerFacts): NowIs {
  if (f.stopping) return { is: "stopping" };
  if (f.organizing) return { is: "organizing", reason: f.organizing };
  const closing: NowIs = { is: "closing", ...(f.answered ? { answered: true as const } : {}) };
  if (f.ends) return closing;
  if (!agent || agent.at === "preparing") return { is: "starting", ...(f.queued ? { queued: true as const } : {}) };
  if (agent.retry) return { is: "retrying", ...agent.retry };
  if (!agent.at || agent.at === "closing") return closing;
  // Any step may ask before it goes on (a yes to what cannot be taken back), not only the tool that is for asking.
  const open = calls.filter((call) => call.is !== "over");
  const card = open.find((call) => f.waitsOn(call.id));
  const working = open.filter((call) => call !== card && !f.asks(call.name));
  if (working.length > 0) return { is: "working", calls: working.map((call) => call.id) };
  if (card) return { is: "asking", callId: card.id };
  const last = answer?.blocks.at(-1);
  if (last?.type === "toolCall") {
    return f.unshown(last.name) ? { is: "thinking" } : { is: "writing", callId: last.id, name: last.name, ...(last.step ? { step: last.step } : {}) };
  }
  if (!last && agent.at === "between" && f.before && LASTS.has(f.before.now.is)) return f.before.now;
  if (!answer || !last?.text.trim()) return { is: "thinking" };
  const part = partId(answer.at, answer.blocks.length - 1);
  return last.type === "thinking" ? { is: "thinking", part } : { is: "saying", part };
}
