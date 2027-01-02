// The messages that wait for the running turn: steers join it at the next step, all that wait by then, and follow-ups
// start one by one when it is done. A person's messages have the id the server gave them, by which it rewords, reorders
// and withdraws them; an extension's messages and notes (`custom`) wait beside them, unseen by the server.
//
// The person's are in the conversation's store too (`keep`), so they outlive this process. Not in Durable's own inbox:
// Durable hands that over by itself after each answer, a steer and a follow-up at once, before a compaction, a changed
// system prompt or a waiting `/compact` had their turn. An extension's are not kept: what they tell, their source tells again.
import type { ImageContent } from "@earendil-works/pi-ai";
import { type ConversationId, defineDoc, type JsonObject, type Tx } from "@earendil-works/pi-durable";
import { compactCommand } from "../shared/compact-command.ts";
import type { AnswerOf, Disposition, QueueChange, QueuedId, QueuedPlace, QueueMode } from "./channel.ts";
import type { CustomMessage } from "./core.ts";
import type { PromptOptionsIn } from "./session-options.ts";
import { fromStored, toStored } from "./transcript.ts";

interface Said extends Omit<QueuedPlace, "id"> {
  readonly id?: string | undefined;
  readonly text: string;
  readonly images?: readonly ImageContent[] | undefined;
}
export type Queued = Said | { readonly mode: QueueMode; readonly custom: CustomMessage };
type Kept = Said & { readonly id: string };

const idOf = (item: Queued) => ("custom" in item ? undefined : item.id);
const isKept = (item: Queued | undefined): item is Kept => item !== undefined && idOf(item) !== undefined;

/** A run that begins with it. */
export const triggerOf = (item: Queued) =>
  "custom" in item
    ? { messageType: "custom" as const, message: item.custom }
    : { messageType: "user" as const, prompt: item.text, ...(item.images ? { images: [...item.images] } : {}), id: item.id };

/** A `/compact` its person sent meanwhile. */
export const compactionIn = (item: Queued | undefined) => (isKept(item) && !item.images?.length ? compactCommand(item.text) : undefined);

/** What a message says is kept apart from its place, which changes more often: it may have pictures. */
type Words = Pick<Kept, "text" | "images" | "shown">;
type Waiting = { order: { id: string; mode: QueueMode; now?: true }[]; words: Record<string, JsonObject> };

export const WaitingDoc = defineDoc<Waiting>({
  kind: "gooko.waiting",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ order: [], words: {} }),
  // Stored whole again, which lets go of what has left, as soon as that is no picture.
  checkpointWhen: ({ words }) => Object.values(words).every(({ images }) => images === undefined),
});

export class MessageQueue {
  #items: Queued[] = [];
  /** The one its person handed over last, while it has no place yet: it neither waits nor is the agent at it. */
  #coming: QueuedId | undefined;
  /** Taken to be sent, and not in the conversation yet. */
  #leaving: Queued[] = [];
  /** The ones in the store, as they are there. */
  #kept: readonly Kept[] = [];
  #cleared = false;
  readonly #changed: (waiting: QueuedId[], taken?: string) => void;

  /** Somebody wrote. */
  onArrival: (() => void) | undefined;

  constructor(changed: (waiting: QueuedId[], taken?: string) => void) {
    this.#changed = changed;
  }

  get items(): readonly Queued[] {
    return this.#items;
  }

  /** The server's messages, in the order they will be sent, with what it shows of them. */
  get places(): QueuedPlace[] {
    const kept = this.#items.filter(isKept).map(({ id, mode, shown }) => ({ id, mode, shown }));
    return [...kept.filter(({ mode }) => mode === "steer"), ...kept.filter(({ mode }) => mode === "followUp")];
  }

  /** What the model can read now: a `/compact` has its turn after the steers before it, and holds those behind it. */
  get steers(): readonly Queued[] {
    const steers = this.#items.filter(({ mode }) => mode === "steer");
    const compaction = steers.findIndex(compactionIn);
    return compaction < 0 ? steers : steers.slice(0, compaction);
  }

  /** Whether an answer gives way to one of them. */
  get isUrgent(): boolean {
    return this.steers.some((item) => isKept(item) && item.now);
  }

  /** Emptied by `clear`, and nothing came since: its person stops the agent. */
  get isCleared(): boolean {
    return this.#cleared;
  }

  get waiting(): QueuedId[] {
    return this.places.map(({ id, mode }) => ({ id, mode }));
  }

  /** What the last process left. */
  restore({ order, words }: Waiting = { order: [], words: {} }): void {
    this.#kept = order.map((place) => ({ ...place, ...fromStored<Words>(words[place.id]) }));
    this.#items = [...this.#kept];
  }

  /** Brings the store in line; `sent`: with what the same commit adds to the conversation, the first of those taken is in it. */
  async keep(tx: Tx, conversation: ConversationId, sent = false): Promise<void> {
    if (sent) this.#leaving.shift();
    const kept = [...this.#leaving, ...this.#items].filter(isKept);
    const before = this.#kept;
    this.#kept = kept;
    if (kept.length === before.length && kept.every((item, at) => item === before[at])) return;
    const stored = await tx.doc(WaitingDoc, conversation);
    stored.order = kept.map(({ id, mode, now }) => ({ id, mode, ...(now ? { now } : {}) }));
    for (const { id } of before) if (!kept.some((item) => item.id === id)) delete stored.words[id];
    for (const { id, text, images, shown } of kept) {
      const old = before.find((item) => item.id === id);
      if (old?.text !== text || old.images !== images || old.shown !== shown) stored.words[id] = toStored({ text, images, shown } satisfies Words);
    }
  }

  /**
   * A message handed over, which `admit` finds a place for: until it waits, is `placed` or refused, a Stop withdraws it
   * too. Told "compacting", it has no place.
   */
  async comes(options: PromptOptionsIn, admit: (options: PromptOptionsIn) => Promise<void>): Promise<void> {
    const { queue: { id, mode } = {}, taken } = options;
    if (id === undefined || mode === undefined || !taken) return admit(options);
    this.#coming = { id, mode };
    const placed = (disposition: Disposition) => {
      if (disposition !== "compacting") this.placed(id);
      taken(disposition);
    };
    try {
      await admit({ ...options, taken: placed });
    } catch (error) {
      this.placed(id);
      throw error;
    }
  }

  /** The agent is at it. */
  placed(id: string | undefined): void {
    if (this.#coming?.id === id) this.#coming = undefined;
  }

  push(item: Queued): void {
    this.#items.push(item);
    this.placed(idOf(item));
    this.#cleared = false;
    if (!idOf(item)) return;
    this.#changed(this.waiting);
    this.onArrival?.();
  }

  /** The next one to send, steers first. */
  peek(modes: readonly QueueMode[]): Queued | undefined {
    return modes.map((mode) => this.#items.find((item) => item.mode === mode)).find((item) => item !== undefined);
  }

  take(item: Queued): void {
    this.#items = this.#items.filter((other) => other !== item);
    this.#leaving.push(item);
    if (idOf(item)) this.#changed(this.waiting, compactionIn(item) ? undefined : idOf(item));
  }

  /** Withdraws them all; returns the server's: every one it handed over that the model will not read. */
  clear(): QueuedId[] {
    const withdrawn = [...this.waiting, ...(this.#coming ? [this.#coming] : [])];
    this.#items = [];
    this.#coming = undefined;
    this.#cleared = true;
    return withdrawn;
  }

  /** `arrange_queue` (channel.ts). An extension's messages keep their place, before the server's. */
  arrange(order: readonly QueueChange[]): AnswerOf<"arrange_queue"> {
    const before = new Map(this.#items.map((item) => [idOf(item), item]));
    const withdrawn = this.waiting.filter(({ id }) => !order.some((item) => item.id === id));
    const kept = order.flatMap(({ id, mode, message, images, shown }): Queued[] => {
      const item = before.get(id);
      if (!item) return [];
      if (message === undefined) return [item.mode === mode ? item : { ...item, mode }];
      return [{ id, mode, now: isKept(item) && item.now, text: message, ...(images?.length ? { images } : {}), ...(shown === undefined ? {} : { shown }) }];
    });
    this.#items = [...this.#items.filter((item) => !idOf(item)), ...kept];
    return { waiting: this.waiting, withdrawn };
  }
}
