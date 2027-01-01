// The turn of a conversation as its server tells it: what its agent says of it (`AgentLive`), and what only the server
// knows (who is waited for, a Stop on its way, a turn whose agent is not up). Every frame of a conversation goes out here.
import { applyImmutable, diffRevisions, type Op } from "@earendil-works/chord/delta";
import type { AgentEvent, TurnState } from "./agent/channel.ts";
import type { AgentProcess } from "./agent/process.ts";
import { keepsWorking } from "./attention/store.ts";
import * as runState from "./conversation-runs.ts";
import type * as rt from "./conversation-runtime.ts";
import { newestTally } from "./entry-projection-batch.ts";
import type { GookoHome } from "./home.ts";
import { log } from "./log.ts";
import type { ConversationState, Dock, ProjectedEntry, ServerMessage } from "./protocol.ts";
import { asksPerson } from "./shared/asks.ts";
import { type AgentLive, isAnswered, type LiveTurn, liveTurn } from "./shared/live-turn.ts";
import { beganAt, tookMs } from "./shared/turn-tally.ts";
import { WRAP_UP_TOOL } from "./shared/wrap-up.ts";
import type { Store } from "./store.ts";

/**
 * What an agent says of its turn, taken up in the order it said it and never ahead of its entries: a thing that is no
 * longer being written must not go before its entry is there.
 *
 * It is taken up at once when its entries are stored already (`upTo`). Otherwise the next sync that works takes it up:
 * the agent answers what it has stored and how often it had spoken by then (`said`), so nothing it said before is ahead
 * of what came with that answer. This holds whatever became of the entry `upTo` names, also one that is only for the
 * model or that was left out.
 */
class Hearing {
  live: AgentLive = {};
  /** The run that is between its `agent_start` and its `agent_settled`: what is heard of one before it is not of the turn that goes on. */
  #began: number | undefined;
  #newest: number | undefined;
  /** What is not taken up yet, oldest first. */
  readonly #waiting: TurnState[] = [];
  /** The newest entry of the agent's that is stored and told. */
  #told: string | undefined;
  /** A sync is on its way that was asked for here. */
  #isAsked = false;
  #failures = 0;

  /** True when something was taken up. */
  hear(said: TurnState): boolean {
    this.#waiting.push(said);
    this.#newest = said.run;
    return this.#take(({ upTo }) => upTo === this.#told);
  }

  /** The agent is at work on the run it spoke of last. */
  begins(): void {
    this.#began = this.#newest;
  }

  ends(): void {
    this.#began = undefined;
  }

  /** What it says of the run it is at work on; nothing before that is taken up. */
  get current(): AgentLive | undefined {
    return this.#began !== undefined && this.live.run === this.#began ? this.live : undefined;
  }

  synced({ said, upTo }: SyncedTo): void {
    this.#isAsked = false;
    this.#failures = 0;
    this.#told = upTo;
    this.#take((each) => each.n <= said || each.upTo === upTo);
  }

  /**
   * It could not be synced. What waits is worth one more try at once, then no more: what the agent does now is true
   * also without its entries, which come with the next sync that works. `gaveUp` when that is so, and nothing that is
   * said of the same entry asks for them again.
   */
  failed(): "gaveUp" | "tries" {
    this.#isAsked = false;
    this.#failures += 1;
    const last = this.#waiting.at(-1);
    if (this.#failures < 2 || !last) return "tries";
    this.#told = last.upTo;
    this.#take(() => true);
    return "gaveUp";
  }

  /** Whether a sync has to be asked for. One at a time, and only while something waits: what it takes up is never asked for again. */
  asks(): boolean {
    if (this.#isAsked || this.#waiting.length === 0) return false;
    this.#isAsked = true;
    return true;
  }

  #take(isDue: (said: TurnState) => boolean): boolean {
    const held = this.#waiting.findIndex((said) => !isDue(said));
    const due = this.#waiting.splice(0, held < 0 ? this.#waiting.length : held);
    for (const { ops } of due) this.live = applyImmutable(this.live, ops);
    return due.length > 0;
  }
}

/** How far a sync got: the agent's newest entry, and how often it had spoken of its turn. */
export interface SyncedTo {
  readonly said: number;
  readonly upTo: string | undefined;
}

type Frame = (epoch: number, seq: number) => ServerMessage;

/** Tells the apps of the turn: every change of it goes through here. */
export class TurnTeller {
  readonly #home: GookoHome;
  readonly #store: Store;
  readonly #sync: (id: string) => void;
  readonly #hearings = new WeakMap<AgentProcess, Hearing>();

  /** `sync`: has the entries of a conversation's agent stored, and then `stored` or `failed` called. */
  constructor(home: GookoHome, store: Store, sync: (id: string) => void) {
    this.#home = home;
    this.#store = store;
    this.#sync = sync;
  }

  /** One frame: the entries a commit stored, and what changed in the turn since it was last told. */
  say(runtime: rt.Runtime, entries: readonly ProjectedEntry[] = []): void {
    // What is stored is not told yet: it would be ahead of its entries. `stored` comes back to it.
    if (runtime.turnFeed.untold !== undefined && entries.length === 0) return;
    const ops = this.#change(runtime);
    if (ops.length + entries.length === 0) return;
    const said = { ...(entries.length > 0 ? { entries } : {}), ...(ops.length > 0 ? { ops } : {}) };
    this.tell(runtime, (epoch, seq) => ({ t: "turn", conversation: runtime.id, epoch, seq, now: Date.now(), ...said }));
  }

  /** For its person the turn is over, though its run may go on. */
  isAnswered({ turnFeed }: rt.Runtime): boolean {
    return isAnswered(turnFeed.turn);
  }

  /** Resolves once a turn whose answer is given has ended, or goes on after all; undefined when there is none. */
  answeredEnds({ turnFeed }: rt.Runtime): Promise<void> | undefined {
    if (!isAnswered(turnFeed.turn)) return undefined;
    const { promise, resolve } = Promise.withResolvers<void>();
    const look = () => {
      if (isAnswered(turnFeed.turn)) return;
      turnFeed.listeners.delete(look);
      resolve();
    };
    turnFeed.listeners.add(look);
    return promise;
  }

  tell({ turnFeed, epoch }: rt.Runtime, build: Frame): void {
    turnFeed.seq += 1;
    if (turnFeed.listeners.size === 0) return;
    const message = build(epoch, turnFeed.seq);
    for (const listener of [...turnFeed.listeners]) listener(message);
  }

  /** A card that opens or goes changes what the turn does, too. */
  sayDock(runtime: rt.Runtime, dock: Dock): void {
    this.say(runtime);
    this.tell(runtime, (epoch, seq) => ({ t: "dock", conversation: runtime.id, epoch, seq, dock }));
  }

  /** Only when it is another. */
  sayState(runtime: rt.Runtime, state: ConversationState): void {
    const words = JSON.stringify(state);
    if (words === runtime.turnFeed.state) return;
    runtime.turnFeed.state = words;
    this.tell(runtime, (epoch, seq) => ({ t: "state", conversation: runtime.id, epoch, seq, state }));
  }

  /** True when the event was about this alone. */
  hear(runtime: rt.Runtime, event: AgentEvent): boolean {
    const hearing = this.#hearing(runtime);
    if (event.type === "agent_start") hearing?.begins();
    if (event.type === "agent_settled") hearing?.ends();
    if (event.type !== "turn_state") return false;
    if (hearing?.hear(event)) this.say(runtime);
    if (hearing?.asks()) this.#sync(runtime.id);
    return true;
  }

  /**
   * Entries that were stored are told, and what the agent said up to them in the same frame. `to`: how far the agent at
   * work got, and nothing when they are of one that was replaced meanwhile, which counted what it said on its own.
   */
  stored(runtime: rt.Runtime, entries: readonly ProjectedEntry[], to: SyncedTo | undefined): void {
    const hearing = to && this.#hearing(runtime);
    if (to) hearing?.synced(to);
    runtime.turnFeed.untold = undefined;
    this.say(runtime, entries);
    if (hearing?.asks()) this.#sync(runtime.id);
  }

  /**
   * A sync broke off. `to`: how far it had got, when its entries were stored before it did; `isCurrent`: it was of the
   * agent at work. True when nobody was told of what was stored: who watches needs the conversation anew, with what the
   * agent said up to there.
   */
  failed(runtime: rt.Runtime, isCurrent: boolean, to: SyncedTo | undefined): boolean {
    const hearing = isCurrent ? this.#hearing(runtime) : undefined;
    const isUntold = runtime.turnFeed.untold !== undefined;
    runtime.turnFeed.untold = undefined;
    if (to) hearing?.synced(to);
    else if (hearing?.failed() === "gaveUp") {
      log.error("conversation", "what its turn does is shown without its entries: they could not be stored twice in a row", { conversation: runtime.id });
      this.say(runtime);
    }
    if (isUntold) runtime.turnFeed.turn = this.#now(runtime);
    else if (to) this.say(runtime);
    if (hearing?.asks()) this.#sync(runtime.id);
    return isUntold;
  }

  /** What the agent at work says; nothing of one that is gone. */
  #hearing({ agent }: rt.Runtime): Hearing | undefined {
    if (!agent?.running) return undefined;
    const known = this.#hearings.get(agent) ?? new Hearing();
    this.#hearings.set(agent, known);
    return known;
  }

  #change(runtime: rt.Runtime): Op[] {
    const before = runtime.turnFeed.turn;
    const next = this.#now(runtime);
    runtime.turnFeed.turn = next;
    if (next === undefined) return before ? [["r", null]] : [];
    return diffRevisions((before ?? null) as never, next as never) as Op[];
  }

  /**
   * The newest entry from before a run. None while its agent has not said where it begins, or that entry is not stored yet:
   * what is stored by then is of before, also a summary of the conversation that was made for the message.
   */
  #beganAfter(id: string, run: runState.Run): number | undefined {
    if (run.phase === "starting" && run.resumes === undefined) return undefined;
    return run.after === undefined ? run.fromSeq : this.#store.entryById(id, run.after)?.seq;
  }

  #now(runtime: rt.Runtime): LiveTurn | undefined {
    const store = this.#store;
    const hearing = this.#hearing(runtime);
    const organizing = hearing?.live.organizing;
    const before = runtime.turnFeed.turn;
    const run = runState.activeRunOf(runtime.runs) ?? runState.storingRunOf(runtime.runs);
    // From the moment a message is taken that begins one: its agent may have to be started first.
    if (!run && runtime.handoff.waitsSince === undefined && organizing === undefined) return undefined;
    const now = Date.now();
    // Until something of it is stored, the newest turn is the one before, also when Gooko stored something of its own meanwhile.
    const newest = run && newestTally(this.#home, store, runtime.id);
    const from = run && this.#beganAfter(runtime.id, run);
    const isStored = run?.goesOnFrom !== undefined || (from !== undefined && (newest?.upTo ?? 0) > from);
    const tally = isStored ? newest : undefined;
    const began = tally && beganAt(tally);
    // The time its person took is known once their answer is stored.
    const rests = tally?.calls.some(({ callId, done }) => callId === run?.goesOnFrom && !done);
    // Until the last of a run is stored, what it said is all there is of it.
    const said = run?.phase === "settling" ? hearing?.live : run?.phase === "streaming" ? hearing?.current : undefined;
    return liveTurn(said, {
      now,
      before,
      id: tally?.turn,
      after: isStored ? (from ?? run?.fromSeq) : undefined,
      since: began === undefined || rests ? undefined : began + (tally?.waitedMs ?? 0),
      tookMs: tally && tookMs(tally),
      queued: runtime.awaitingRoom && store.conversation(runtime.id)?.status !== "preparing",
      organizing,
      ends: run?.phase === "settling",
      answered: tally?.reply?.done === true,
      stopping: runtime.stopping !== undefined || run?.abortedBy !== undefined,
      waitsOn: (callId) => {
        const card = callId === run?.goesOnFrom ? undefined : store.attention.get(callId);
        return card?.resolvedAt === null && !keepsWorking(card);
      },
      unfinished: tally?.calls.flatMap(({ callId, card, done }) => (card || done ? [] : [callId])) ?? [],
      asks: asksPerson,
      unshown: (tool) => tool === WRAP_UP_TOOL,
    });
  }
}
