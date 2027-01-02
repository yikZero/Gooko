// Stop: ends a conversation's turn and gives the person their waiting messages back (docs/guardrails/waiting-messages.md, I1).
import { type AgentProcess, NoAnswer } from "./agent/process.ts";
import { answerError, type ClientLanguage, pick } from "./client-errors.ts";
import { failedAck, REFUSALS } from "./command-refusals.ts";
import { fitUnsent } from "./conversation-fit.ts";
import { arrangeAs, type TrackedQueuedItem } from "./conversation-queue.ts";
import type { Runtime } from "./conversation-runtime.ts";
import type { ServerMessage } from "./protocol.ts";
import type { Store } from "./store.ts";

/** How long the device that stopped has to take its messages back before they show as unsent. */
export const UNSENT_SHOWN_AFTER_MS = 1000;

/** Empties the agent's queue for a Stop: every message that it was given and that the model has not read. */
async function clearAgentQueue(runtime: Runtime, agent: AgentProcess, timeoutMs: number | undefined): Promise<TrackedQueuedItem[]> {
  const known = [...runtime.queuedItems, ...(runtime.inFlight ? [runtime.inFlight.item] : [])];
  const { withdrawn } = await agent.call({ type: "clear_queue" }, timeoutMs);
  return arrangeAs(withdrawn, known);
}

/** With its person again, on a device or still to be taken back there. */
export function isGivenBack(store: Store, key: string): boolean {
  const state = store.commandState(key)?.state;
  return state === "interrupted" || state === "dismissed";
}

/** No agent will get it: what its hand-off comes to does not change that. */
export const isWithdrawn = (store: Store, key: string): boolean => isGivenBack(store, key) || store.commandState(key)?.state === "cancelled";

/** Nobody knows yet that it is anywhere else. */
const UNDECIDED: ReadonlySet<string | undefined> = new Set(["pending", "sent", "unknown"]);

/**
 * The one place that says where messages go that no agent will get. The person's own are theirs again: recorded as unsent
 * in the moment they leave where they waited, so they are never nowhere, until a device has them back. The rest is
 * cancelled. Answer claims are released. True when some of the person's were given back.
 */
export function withdraw(runtime: Runtime, store: Store, id: string, items: readonly TrackedQueuedItem[]): boolean {
  const keys = items.map((item) => item.commandKey);
  // One that came back already, that the person deleted or that is stored after all is not brought back.
  const own = items.filter((item) => runtime.handoff.isOurs(item)).map((item) => item.commandKey);
  const back = own.filter((key) => UNDECIDED.has(store.commandState(key)?.state) && !store.isStored(id, key));
  for (const key of back) {
    store.setCommandState(key, "interrupted");
    runtime.givenBack.add(key);
  }
  store.cancelQueued(
    id,
    keys.filter((key) => !own.includes(key)),
  );
  runtime.queuedItems = runtime.queuedItems.filter((item) => !keys.includes(item.commandKey));
  runtime.handoff.landed(own);
  store.attention.releaseAnswerClaimsByKeys(keys, { silentChanged: true });
  return back.length > 0;
}

/** What goes with an agent that is gone. After a Stop also what it had and never stored: nobody can ask it any more. */
export function leftByAgent(runtime: Runtime): readonly TrackedQueuedItem[] {
  const { queuedItems, inFlight, handoff, stopping } = runtime;
  const had = stopping === undefined ? [] : [...(inFlight ? [inFlight.item] : []), ...handoff.begun];
  return [...queuedItems, ...had.filter((item) => item.fromPerson)];
}

export interface Stop {
  readonly runtime: Runtime;
  readonly store: Store;
  readonly id: string;
  readonly key: string;
  readonly language: ClientLanguage | undefined;
  readonly timeoutMs: number | undefined;
  /** The conversation's child, once it has started. */
  child(): Promise<AgentProcess>;
  dockChanged(): void;
  /** Messages were recorded as unsent. */
  leftUnsent(): void;
  /** The queue is empty and the messages are out of it, long before a turn slow to end has: the answer for a device. */
  cleared(ack: ServerMessage): void;
}

/**
 * Ends the turn: the agent's queue first, then the run. A child that does not answer is ended. Resolves once it is over.
 *
 * Every message sent before it is decided on by the time it is answered, and by one alone: what Gooko still holds, here;
 * what the agent was given, by the agent, in its answer to `clear_queue`; what an agent was given that is gone, by its end.
 */
export async function stopTurn(stop: Stop): Promise<ServerMessage> {
  const { runtime, store, id, key } = stop;
  const told = (error: unknown) => answerError(error, { language: stop.language, what: "abort", conversation: id }).message;
  // An earlier Stop that is not through yet answers with what it gave back itself.
  if (runtime.stopping === undefined) runtime.givenBack.clear();
  const takeOut = (items: readonly TrackedQueuedItem[]) => {
    const left = withdraw(runtime, store, id, items);
    if (left) stop.leftUnsent();
    return left;
  };
  /** With what this Stop gave back and no answer has said yet, whatever became of the turn. */
  const answer = (ack: Extract<ServerMessage, { readonly t: "ack" }>): ServerMessage => {
    const dropped = fitUnsent(store.unsentMessages(id).filter((message) => runtime.givenBack.delete(message.id)));
    return { ...ack, ...(dropped.length > 0 ? { dropped } : {}) };
  };
  // Before the first await, so nothing that waits at Gooko is handed over any more.
  const held = takeOut(runtime.handoff.stop(runtime.inFlight?.item.commandKey));
  const cancelCards = () => store.attention.resolveConversation(id, "cancelled", "stop", (r) => r.kind === "question" || r.kind === "update").length > 0;
  // Stopping an idle conversation never starts a child; it still cancels an open question or update.
  if ((!runtime.agent?.running || runtime.closing) && !runtime.starting) {
    // Its agent died, and these waited for the next one.
    const waited = takeOut(runtime.queuedItems);
    if (!cancelCards() && (waited || held)) stop.dockChanged();
    store.setCommandState(key, "sent");
    return answer({ t: "ack", key, status: "accepted" });
  }
  let agent: AgentProcess;
  let isAnswered = false;
  try {
    agent = await stop.child();
  } catch (error) {
    // What waited for the agent that was to go on with the turn.
    takeOut(runtime.queuedItems);
    const reason = told(error);
    store.setCommandState(key, "failed", reason);
    return answer(failedAck(key, reason));
  }
  try {
    const handing = runtime.inFlight?.item.commandKey;
    const cleared = await clearAgentQueue(runtime, agent, stop.timeoutMs);
    takeOut(cleared);
    // One that its sender keeps: its hand-off, which is not over, tells them.
    const isOut = cleared.some((item) => item.commandKey === handing);
    if (handing !== undefined && isOut && !isWithdrawn(store, handing)) store.setCommandState(handing, "cancelled");
    if (!cancelCards()) stop.dockChanged();
    const ack = answer({ t: "ack", key, status: "accepted" });
    stop.cleared(ack);
    isAnswered = true;
    await agent.call({ type: "abort" }, stop.timeoutMs ?? 120_000);
    store.setCommandState(key, "sent");
    return ack;
  } catch (error) {
    // It answered with an error: refused. It died or did not answer: we cannot tell whether it stopped by itself.
    const refused = agent.running && !(error instanceof NoAnswer);
    if (!refused) {
      cancelCards();
      // Stop means stop: a child that does not answer it is ended, or the run would show as running until a restart.
      // Once it is gone, what was sent meanwhile starts a new one. What it had goes with it (`leftByAgent`), here when
      // the turn was to go on with another.
      agent.kill("SIGKILL");
      await agent.stop(0);
      takeOut(runtime.queuedItems);
    }
    const detail = told(error);
    const reason = refused ? detail : pick(REFUSALS.lostAgent(detail), stop.language);
    store.setCommandState(key, refused ? "failed" : "unknown", reason);
    // The device has its answer: what came back after it is for another Stop's, if one waits for its own.
    return isAnswered ? failedAck(key, reason) : answer(failedAck(key, reason));
  }
}
