// What the model reads next of the messages that wait (message-queue.ts), made ready to send, and how a message gets
// into the conversation without a request of its own.
import type { EntryDraft, Tx } from "@earendil-works/pi-durable";
import type { AnswerOf, QueueChange, QueuedId, QueueMode } from "./channel.ts";
import type { Core } from "./core.ts";
import { fitPrompt } from "./images.ts";
import { compactionIn, type MessageQueue, type Queued } from "./message-queue.ts";
import { customInput, type Input, inputDraft, saidInput } from "./notes.ts";

/** An input with what goes in right after it. */
export type Given = Input & { readonly after?: readonly EntryDraft[] };

export interface ReadingHost {
  readonly stopped: () => boolean;
  /** How often the person has stopped the agent. */
  readonly stops: () => number;
  /** Does a `/compact` that waited, unless they stopped the agent since `stops`. */
  readonly compact: (instructions: string, stops: number) => Promise<void>;
  /** A message as the model gets it. */
  readonly expand: (text: string) => string;
}

export class Reading {
  readonly #core: Core;
  readonly #queue: MessageQueue;
  readonly #host: ReadingHost;

  constructor(core: Core, queue: MessageQueue, host: ReadingHost) {
    this.#core = core;
    this.#queue = queue;
    this.#host = host;
  }

  /** `sent`: the message taken last is dealt with. */
  keep(sent = false): Promise<void> {
    return this.#core.commit((tx) => this.#queue.keep(tx, this.#core.root.id, sent));
  }

  async clear(): Promise<QueuedId[]> {
    const withdrawn = this.#queue.clear();
    await this.keep();
    return withdrawn;
  }

  async arrange(order: readonly QueueChange[]): Promise<AnswerOf<"arrange_queue">> {
    const expanded = order.map((item) => (item.message === undefined ? item : { ...item, message: this.#host.expand(item.message) }));
    const arranged = this.#queue.arrange(expanded);
    await this.keep();
    return arranged;
  }

  /** Whether one waits that the model can read now: a `/compact` has its turn after what came before it. */
  get hasSteer(): boolean {
    const next = this.#queue.peek(["steer"]);
    return !this.#host.stopped() && next !== undefined && !compactionIn(next);
  }

  /** The next message that waits. A `/compact` before it is done now: the step it waited for is over. */
  async peek(modes: readonly QueueMode[]): Promise<Queued | undefined> {
    const stops = this.#host.stops();
    for (;;) {
      const item = this.#host.stopped() ? undefined : this.#queue.peek(modes);
      const compaction = compactionIn(item);
      if (!item || !compaction) return item;
      this.#queue.take(item);
      await this.#core.written;
      // The conversation may just have been compacted by itself.
      if (this.#core.transcript.getLeafEntry()?.type !== "compaction") await this.#host.compact(compaction.instructions, stops);
      await this.keep(true);
    }
  }

  /**
   * One `followUp`, which wait until the model has nothing more to do, or the steers, all of which were to be read now:
   * those before the last go into the conversation here. Whoever asks for it sees that it is stored, also when the run is
   * stopped meanwhile: nobody else has it any more.
   */
  async take(modes: readonly QueueMode[], prepare?: () => Promise<void>): Promise<Input | undefined> {
    if (!(await this.peek(modes))) return undefined;
    await prepare?.();
    const first = await this.peek(modes);
    if (!first) return undefined;
    // All at once: were one withdrawn while another is stored, nobody would ask the model about that other.
    this.#queue.take(first);
    const items = [first];
    while (first.mode === "steer" && this.hasSteer) {
      const next = this.#queue.peek(["steer"])!;
      this.#queue.take(next);
      items.push(next);
    }
    for (;;) {
      const item = items.shift()!;
      const input = "custom" in item ? customInput(item.custom) : saidInput(await fitPrompt(item.text, item.images ?? [], this.#core), item.id);
      if (items.length === 0) return input;
      await this.#core.commit((tx) => this.place(tx, input));
    }
  }

  /** The message taken last goes into the conversation as it is, for a request that is made anyway or a message after it. */
  async place(tx: Tx, { after = [], ...input }: Given): Promise<undefined> {
    await this.#queue.keep(tx, this.#core.root.id, true);
    for (const draft of [inputDraft(input), ...after]) await tx.appendEntry(this.#core.root.id, draft);
  }
}
