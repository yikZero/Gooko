// Messages Gooko took for a conversation that its Pi child does not have yet (docs/architecture.md, "Client protocol"): every device shows
// them waiting (`HandoffMessage`) from the moment a command is recorded until Pi queued it, handled it, or stored the
// message of the run it started. A hand-off that waits out a compaction (Pi refuses prompts during one, for a minute or
// two), for room for its process or for a stopped turn to end is answered at once, so the sender's composer is free again; if it then fails, it is
// reported as interrupted.

import type { PreparedCommand } from "./conversation-input.ts";
import { buildTrackedQueuedItem, publicMessage, type TrackedQueuedItem } from "./conversation-queue.ts";
import type { Command, HandoffMessage, QueueMode, ServerMessage } from "./protocol.ts";

type MessageCommand = Exclude<Command, { readonly type: "abort" }>;

interface Held {
  readonly item: TrackedQueuedItem;
  readonly mode: HandoffMessage["mode"];
  /** Pi started a run with it: it leaves once that run's user message is stored. */
  started: boolean;
  /** The agent took it from its queue to read it: the queue shows it until it is stored. */
  taken?: true;
  /** Its sender was told it is accepted before Pi had it: it no longer keeps the message. */
  answered: boolean;
}

export class Handoff {
  #held: Held[] = [];
  readonly #waiters = new Set<() => void>();

  /** The command as Pi gets it (its prompt text) and as a queue shows it. `midTurn`: where a `prompt` waits while a turn runs. */
  static track(key: string, command: MessageCommand, prepared: PreparedCommand, fromPerson = false, midTurn: QueueMode = "follow_up"): TrackedQueuedItem {
    return buildTrackedQueuedItem({
      commandKey: key,
      // An answer joins the turn that runs at its next step: what waits for it there need not wait for the end.
      mode: command.type === "answer" ? "steer" : command.type === "prompt" ? midTurn : command.type,
      rawMessage: prepared.rawMessage,
      originalMessage: prepared.displayText,
      files: prepared.files,
      quote: prepared.quote,
      sender: prepared.sender,
      said: prepared.said,
      origin: prepared.origin,
      intent: prepared.intent,
      details: prepared.details,
      answers: prepared.answers,
      hadAssistantPrefix: prepared.includeAssistantPrefix,
      fromPerson,
    });
  }

  /** `busy`: a run is going or starting, so this one is queued (or steered in) rather than starting one. */
  add(item: TrackedQueuedItem, busy: boolean): void {
    // Behind another message Gooko holds, it queues too: that one starts the run.
    const queues = busy || this.#held.length > 0;
    this.#held.push({ item, mode: queues ? item.mode : "prompt", started: false, answered: false });
  }

  item(key: string): TrackedQueuedItem | undefined {
    return this.#held.find((held) => held.item.commandKey === key)?.item;
  }

  /** Whether its sender was told it is accepted, and so no longer keeps it. */
  answered(key: string): boolean {
    return this.#held.some((held) => held.answered && held.item.commandKey === key);
  }

  /** Its sender lost the answer and asked again under the same key: told that it is here, it keeps the message no longer. */
  toldAccepted(key: string): void {
    for (const held of this.#held) if (held.item.commandKey === key) held.answered = true;
  }

  /** Pi started a run with it: shown until that run's user message is stored (`landed`). */
  started(key: string): void {
    const held = this.#held.find((one) => one.item.commandKey === key);
    if (held) held.started = true;
  }

  /** Whether the agent took it from its queue and is about to store it. One not here is stored, or was lost with its agent. */
  isRead(key: string): boolean {
    return this.#held.some((held) => held.taken === true && held.item.commandKey === key);
  }

  /** Leaves unless a run started with it (failed, stopped, refused, queued). True if it left. */
  release(key: string): boolean {
    const before = this.#held.length;
    this.#held = this.#held.filter((held) => held.started || held.item.commandKey !== key);
    return this.#held.length !== before;
  }

  /**
   * A Stop: the person's own messages that wait here and that their sender no longer keeps, to be given back; they leave.
   * Not the one `handing` names: Pi may be taking it right now.
   */
  takeAnswered(handing?: string): TrackedQueuedItem[] {
    const back = this.#held.filter((held) => held.answered && !held.started && held.item.fromPerson && held.item.commandKey !== handing);
    this.#held = this.#held.filter((held) => !back.includes(held));
    return back.map((held) => held.item);
  }

  /** The agent took it from its queue: it stays there for the clients until it is stored, a moment later. */
  took(item: TrackedQueuedItem): void {
    const held = this.#held.find((one) => one.item.commandKey === item.commandKey);
    if (held) Object.assign(held, { item, started: true, taken: true });
    else this.#held.push({ item, mode: item.mode, started: true, answered: false, taken: true });
  }

  /** Whether a message of its person's waits here. */
  get holdsOwn(): boolean {
    return this.#held.some((held) => held.item.fromPerson && !held.started);
  }

  /** Since when the oldest message that begins a turn has waited for its agent. */
  get waitsSince(): number | undefined {
    return this.#held.find((held) => !held.started)?.item.createdAt;
  }

  /** What the agent has taken and not stored yet, oldest first: they stand before what waits in its queue. */
  get taken(): TrackedQueuedItem[] {
    return this.#held.filter((held) => held.taken).map((held) => held.item);
  }

  /** The messages of these commands were stored. True if any left. */
  landed(keys: readonly string[]): boolean {
    const before = this.#held.length;
    this.#held = this.#held.filter((held) => !keys.includes(held.item.commandKey));
    return this.#held.length !== before;
  }

  startedKeys(): string[] {
    return this.#held.filter((held) => held.started).map((held) => held.item.commandKey);
  }

  /** A run settled (`keys`: those started when it did) or the child is gone (all): stored by now, or never will be. */
  clearStarted(keys?: readonly string[]): boolean {
    const before = this.#held.length;
    this.#held = this.#held.filter((held) => !held.started || (keys !== undefined && !keys.includes(held.item.commandKey)));
    return this.#held.length !== before;
  }

  /** As clients see them; one Pi reported queued meanwhile shows in the queue instead. */
  toPublic(queued: readonly { readonly id: string }[]): HandoffMessage[] {
    return this.#held
      .filter((held) => !held.taken && !queued.some((item) => item.id === held.item.id))
      .slice(0, 20)
      .map(({ item, mode }) => ({ ...publicMessage(item), key: item.commandKey, mode }));
  }

  /**
   * A client's command's answer: its hand-off's, or "accepted" once it waits for something slow (`slow`: a compaction,
   * room for its process or a turn being stopped now; `holdAll`: one that starts before Pi has it). `late` gets the hand-off's own answer when the
   * sender already heard back.
   */
  answer(key: string, slow: boolean, delivery: Promise<ServerMessage>, late: (ack: ServerMessage) => void): Promise<ServerMessage> {
    let held = false;
    let hold = () => {};
    const early = new Promise<ServerMessage>((resolve) => {
      hold = () => {
        held = true;
        this.toldAccepted(key);
        resolve({ t: "ack", key, status: "accepted" });
      };
    });
    if (slow) hold();
    else this.#waiters.add(hold);
    void delivery.then(
      (ack) => {
        this.#waiters.delete(hold);
        if (held) late(ack);
      },
      () => this.#waiters.delete(hold),
    );
    return Promise.race([delivery, early]);
  }

  /** A compaction started or the conversation waits for room: what waits for Pi waits for that now, so those senders hear back. */
  holdAll(): void {
    for (const hold of this.#waiters) hold();
    this.#waiters.clear();
  }
}
