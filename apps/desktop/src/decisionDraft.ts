// What a person has filled in on a question's card and how far its answer got, in one place. It is the conversation's, not
// the card's on screen: putting the card off, turning to another question, looking at another conversation or a send that
// failed costs none of it. In memory, for the cards of this window.
import { useCallback, useSyncExternalStore } from "react";
import type { CommandResult } from "./clientTypes.ts";
import { keyToRepeat } from "./commandRetry.ts";
import type { AskDecisionAnswer, AskQuestion, PendingDecisionBatch } from "./decisions.ts";

/** What stands on a question: the text in its field and, where several can be chosen, those that are. */
export interface Filled {
  readonly own: string;
  readonly picked: readonly string[];
}

export interface DecisionDraft {
  /** The question on screen. */
  readonly index: number;
  /** The answers given so far, by question id. */
  readonly answers: Readonly<Record<string, AskDecisionAnswer>>;
  readonly filled: Readonly<Record<string, Filled>>;
  /** `sending`: on its way. `sent`: the server has it, and its list still names the card for a moment. */
  readonly state?: "sending" | "sent";
  /** Why the answers did not go, or may not have; until they are sent again. */
  readonly failure?: string;
  /** The key the same answers may have arrived under. */
  readonly lost?: { readonly answers: string; readonly key: string };
}

/** What became of a send. `result`: of a command, whose key may have to be used again. */
export interface Sent {
  readonly failure?: string;
  readonly result?: CommandResult;
}

export type SendAnswers = (answers: DecisionDraft["answers"], key: string, repeated: boolean) => Promise<Sent>;

const NEW: DecisionDraft = { index: 0, answers: {}, filled: {} };
const NOTHING: Filled = { own: "", picked: [] };
const MAX_CARDS = 50;

export const filledIn = (draft: DecisionDraft, question: AskQuestion): Filled => draft.filled[question.id] ?? NOTHING;

const filledBy = (answer: AskDecisionAnswer): Filled => (typeof answer === "string" ? NOTHING : { own: answer.text ?? "", picked: answer.options ?? [] });

/** The answer as it stands on the card: what was given, unless something else was filled in since. */
export function standingAnswer(draft: DecisionDraft, question: AskQuestion): AskDecisionAnswer | undefined {
  const given = draft.answers[question.id];
  const { own, picked } = filledIn(draft, question);
  const text = own.trim();
  if (question.kind === "decision" && question.multiSelect) {
    if (picked.length > 0 || text) return { options: picked, ...(text ? { text } : {}) };
    return given === "skip" ? given : undefined;
  }
  if (text) return { text };
  return typeof given === "object" && given.text !== undefined ? undefined : given;
}

export class DecisionDrafts {
  /** By card (`callId`), the one touched last at the end. */
  readonly #drafts = new Map<string, DecisionDraft>();
  readonly #listeners = new Set<() => void>();
  readonly #newKey: () => string;

  constructor(newKey: () => string = () => crypto.randomUUID()) {
    this.#newKey = newKey;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  get(card: string | undefined): DecisionDraft {
    return (card !== undefined && this.#drafts.get(card)) || NEW;
  }

  #change(card: string, patch: Partial<DecisionDraft>): void {
    const next = { ...this.get(card), ...patch };
    this.#drafts.delete(card);
    this.#drafts.set(card, next);
    for (const oldest of this.#drafts.keys()) {
      if (this.#drafts.size <= MAX_CARDS) break;
      this.#drafts.delete(oldest);
    }
    this.#tell();
  }

  #tell(): void {
    for (const listener of [...this.#listeners]) listener();
  }

  show(card: string, index: number): void {
    this.#change(card, { index });
  }

  fill(card: string, question: string, filled: Filled): void {
    this.#change(card, { filled: { ...this.get(card).filled, [question]: filled } });
  }

  /** An answer goes on to the next question without one; the last of them sends them all. */
  async answer(batch: PendingDecisionBatch, question: string, answer: AskDecisionAnswer, send: SendAnswers): Promise<void> {
    const { callId, questions } = batch;
    const draft = this.get(callId);
    if (draft.state) return;
    const answers = { ...draft.answers, [question]: answer };
    const open = questions.findIndex(({ id }) => !(id in answers));
    this.#change(callId, { answers, filled: { ...draft.filled, [question]: filledBy(answer) }, ...(open >= 0 ? { index: open } : {}) });
    if (open < 0) await this.send(batch, send);
  }

  /** Sends what stands on the card. A question left without an answer comes on screen instead. */
  async send(batch: PendingDecisionBatch, send: SendAnswers): Promise<void> {
    const { callId, questions } = batch;
    const draft = this.get(callId);
    if (draft.state) return;
    const standing = questions.map((question) => [question.id, standingAnswer(draft, question)] as const);
    const open = standing.findIndex(([, answer]) => answer === undefined);
    if (open >= 0) return this.show(callId, open);
    const answers = Object.fromEntries(standing) as DecisionDraft["answers"];
    const said = JSON.stringify(standing);
    const lost = draft.lost?.answers === said ? draft.lost.key : undefined;
    const key = lost ?? this.#newKey();
    this.#change(callId, { answers, state: "sending", failure: undefined });
    const { failure, result } = await send(answers, key, lost !== undefined).catch(
      (error): Sent => ({ failure: error instanceof Error ? error.message : String(error) }),
    );
    // Forgotten meanwhile (`clear`).
    if (this.get(callId).state !== "sending") return;
    const again = result && keyToRepeat(result, key, lost !== undefined);
    this.#change(callId, { state: failure === undefined ? "sent" : undefined, failure, lost: again === undefined ? undefined : { answers: said, key: again } });
  }

  /** The server says itself what became of a card it has the answer to: from here on its word shows or hides it. */
  handedOver(card: string): void {
    if (this.get(card).state === "sent") this.#change(card, { state: undefined });
  }

  /** On unpair: the next person's cards are not these. */
  clear(): void {
    this.#drafts.clear();
    this.#tell();
  }
}

export const decisionDrafts = new DecisionDrafts();

export function useDecisionDraft(card: string | undefined): DecisionDraft {
  return useSyncExternalStore(
    decisionDrafts.subscribe,
    useCallback(() => decisionDrafts.get(card), [card]),
  );
}
