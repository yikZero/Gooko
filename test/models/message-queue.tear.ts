// Tear model C: the messages that wait for a running turn, on both sides of the channel to the agent: the server's list
// (src/conversation-runtime.ts, src/conversation-queue.ts) against the queue the model is fed from
// (src/agent/message-queue.ts). What each side says reaches the other later, in order; meanwhile the model takes
// messages, an extension queues notes of its own, and the person edits, reorders, withdraws or stops. The agent takes a
// while to find a place for a message it was handed, so a Stop (src/conversation-stop.ts) meets one at every step of its
// way. After each change the agent brings its store in line, from which a new process would take what waits.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TaskHostScheduler } from "@anomaly/tear/host";
import { assert, type Choice, choice, expect, host, test } from "@anomaly/tear/mbt";
import type { ConversationId, Tx } from "@earendil-works/pi-durable";
import type { AgentCommand, AnswerOf, Disposition, QueuedId } from "../../src/agent/channel.ts";
import { MessageQueue } from "../../src/agent/message-queue.ts";
import type { AgentProcess } from "../../src/agent/process.ts";
import {
  agentMode,
  applyQueueMutation,
  buildTrackedQueuedItem,
  executeQueueMutation,
  type QueueMutation,
  type TrackedQueuedItem,
  toPublicQueue,
} from "../../src/conversation-queue.ts";
import { adoptQueueUpdate, createRuntime } from "../../src/conversation-runtime.ts";
import { isWithdrawn, stopTurn, withdraw } from "../../src/conversation-stop.ts";
import { gookoHome, prepareHome } from "../../src/home.ts";
import type { QueueMode, ServerMessage } from "../../src/protocol.ts";
import { Store } from "../../src/store.ts";

export const BUG = "shows-what-the-model-has-got";
const CONV = "q-conv";

export type Act =
  | { op: "enqueue"; mode: QueueMode; text: string; fromPerson: boolean }
  | { op: "edit"; index: number; text: string }
  | { op: "delete"; index: number }
  | { op: "steer_now"; index: number }
  | { op: "reorder_reverse" }
  | { op: "clear_all"; keepSteer: boolean }
  | { op: "stop" }
  | { op: "model_takes_one" }
  | { op: "run_ends" }
  /** An extension queues a note of its own. */
  | { op: "note" };

interface Snap {
  /** `id:mode` in order, as each side has it. */
  readonly agent: readonly string[];
  readonly shown: readonly string[];
  /** What the model will read, and what the server believes it will. */
  readonly agentTexts: readonly string[];
  readonly shownTexts: readonly string[];
  /** `id:mode text` in order: what waits, and what a new process would find. */
  readonly waits: readonly string[];
  readonly stored: readonly string[];
  readonly publicModes: readonly QueueMode[];
  /** Messages the model got more than once. */
  readonly twice: readonly string[];
  /** Messages that are not in exactly one place: with the model, waiting, or cancelled or given back. */
  readonly misplaced: readonly string[];
  readonly handedBackOfOthers: boolean;
  /** Messages sent before a Stop that were nowhere, or not in its answer though given back, when it was answered. */
  readonly leftOpen: readonly string[];
  /** The person's messages that a Stop kept from the agent and whose sender was told that they failed: there twice. */
  readonly toldFailed: readonly string[];
  readonly notes: number;
  readonly notesExpected: number;
}

class QueueModelApp {
  readonly dir = mkdtempSync(join(tmpdir(), "gooko-tear-queue-"));
  readonly home = gookoHome({ GOOKO_HOME: this.dir });
  readonly store: Store;
  readonly sched = new TaskHostScheduler();
  readonly bug: string | undefined;
  readonly runtime = createRuntime(CONV, false);

  /** The agent's side. */
  readonly #queue = new MessageQueue((waiting, taken) => this.#say(() => adoptQueueUpdate(this.runtime, this.store, { waiting, ...(taken ? { taken } : {}) })));
  #running = true;
  #stops = 0;
  readonly #got: string[] = [];
  readonly #stored: Parameters<MessageQueue["restore"]>[0] = { order: [], words: {} };
  #storing: Promise<void> = Promise.resolve();
  #notes = 0;
  #notesExpected = 0;
  /** What is on its way to the agent, and from it: each arrives in the order it was sent. */
  #toAgent: Promise<unknown> = Promise.resolve();
  #toServer: Promise<unknown> = Promise.resolve();

  #dispatch: Promise<unknown> = Promise.resolve();
  readonly #sent: { readonly id: string; readonly key: string; readonly fromPerson: boolean }[] = [];
  #stopped = 0;
  /** What the Stops have answered with. */
  readonly #dropped: string[] = [];
  /** What its person deleted, or tried to. */
  readonly #deleted = new Set<string>();
  #handedBackOfOthers = false;
  readonly #leftOpen: string[] = [];
  readonly #toldFailed: string[] = [];

  constructor(bug?: string) {
    this.bug = bug;
    prepareHome(this.home);
    this.store = new Store(join(this.dir, "app.sqlite"));
    const owner = this.store.accounts.owner().id;
    this.runtime.agent = this.#agent;
    this.store.upsertConversation({ id: CONV, kind: "main", cwd: this.dir, title: "Q", userId: owner, ownerConversation: CONV });
  }

  /** `Session` does it in a transaction, one after the other. */
  #keep(sent = false): void {
    const tx = { doc: () => Promise.resolve(this.#stored) } as Pick<Tx, "doc"> as Tx;
    this.#storing = this.#storing.then(() => this.#queue.keep(tx, 1 as ConversationId, sent));
  }

  stored(): Promise<void> {
    return this.#storing;
  }

  #say(deliver: () => void): void {
    this.#toServer = this.#toServer.then(() => this.sched.defer("server:hears", deliver));
  }

  readonly #agent = {
    call: (command: AgentCommand): Promise<unknown> =>
      new Promise((resolve) => {
        this.#toAgent = this.#toAgent.then(() =>
          this.sched.defer("agent:hears", () => {
            const answers = (answer: unknown) => {
              this.#keep();
              this.#say(() => resolve(answer));
            };
            if (command.type === "prompt") this.#place(command, answers);
            else answers(this.#handle(command));
          }),
        );
      }),
    running: true,
  } as unknown as AgentProcess;

  /** `Session.prompt`: what its extensions make of it comes first, and a Stop may come meanwhile. */
  #place(command: Extract<AgentCommand, { type: "prompt" }>, answers: (answer: unknown) => void): void {
    const { id, mode } = command.queue!;
    const stops = this.#stops;
    const given = { source: "rpc" as const, queue: { id, mode }, taken: (disposition: Disposition) => answers({ disposition }) };
    void this.#queue.comes(given, async ({ taken }) => {
      await this.sched.defer("agent:places", () => {
        if (stops !== this.#stops) return taken?.("stopped");
        const disposition = this.#running ? "queued" : "started";
        if (this.#running) this.#queue.push({ id, mode, text: command.message });
        else this.#got.push(id);
        this.#running = true;
        taken?.(disposition);
      });
    });
  }

  #handle(command: AgentCommand): unknown {
    switch (command.type) {
      case "arrange_queue":
        return this.#queue.arrange(command.order);
      case "clear_queue": {
        this.#notesExpected = 0;
        this.#stops += 1;
        return { withdrawn: this.#queue.clear() };
      }
      case "abort":
        this.#running = false;
        return undefined;
      default:
        throw new Error(`The model has no ${command.type}`);
    }
  }

  #serialized<T>(work: () => Promise<T>): Promise<T> {
    const job = this.#dispatch.then(work);
    this.#dispatch = job.catch(() => undefined);
    return job;
  }

  /** `ConversationHost.command` and `#deliver`, without what is not the queue's. */
  async enqueue(mode: QueueMode, text: string, fromPerson: boolean): Promise<void> {
    const { runtime, store } = this;
    const epoch = runtime.stopEpoch;
    const n = this.#sent.length + 1;
    const key = `cmd-${n}`;
    const item = buildTrackedQueuedItem({ id: `q-${n}`, commandKey: key, mode, rawMessage: text, originalMessage: text, fromPerson, createdAt: n });
    this.#sent.push({ id: item.id, key, fromPerson });
    store.recordCommand(key, CONV, { type: mode, message: text });
    runtime.handoff.add(item, true);
    const failed = { t: "ack", key, status: "failed" } as const;
    const handedOver = this.#serialized(async (): Promise<ServerMessage> => {
      while (runtime.stopping !== undefined) await runtime.stopping;
      if (runtime.stopEpoch === epoch) {
        runtime.inFlight = { item, taken: false };
        const { disposition } = (await this.#agent.call({
          type: "prompt",
          message: text,
          queue: { id: item.id, mode: agentMode(mode) },
        })) as AnswerOf<"prompt">;
        runtime.inFlight = undefined;
        if (disposition !== "stopped" && !isWithdrawn(store, key)) {
          store.setCommandState(key, "sent", undefined, disposition);
          runtime.handoff.toldAccepted(key);
          return { t: "ack", key, status: "accepted" };
        }
      }
      withdraw(runtime, store, CONV, [item]);
      if (!isWithdrawn(store, key)) store.setCommandState(key, "cancelled");
      return failed;
    }).finally(() => runtime.handoff.release(key));
    const ack = await runtime.handoff.answer(key, runtime.stopping !== undefined, handedOver, () => undefined);
    if (fromPerson && ack.t === "ack" && ack.status === "failed") this.#toldFailed.push(item.id);
    await handedOver;
  }

  mutate(mutation: QueueMutation): Promise<unknown> {
    const { home, store, runtime } = this;
    return this.#serialized(async () => {
      const { nextItems } = applyQueueMutation(runtime.queuedItems, mutation, { home, conversationId: CONV });
      for (const item of runtime.queuedItems) if (!nextItems.some(({ id }) => id === item.id)) this.#deleted.add(item.id);
      await executeQueueMutation({ home, store, agent: this.#agent, conversationId: CONV, queue: runtime, mutation });
      if (this.bug === BUG) runtime.queuedItems = [...nextItems];
    });
  }

  async stop(): Promise<unknown> {
    const { runtime, store } = this;
    runtime.stopEpoch += 1;
    const before = [...this.#sent];
    const over = stopTurn({
      ...{ runtime, store, id: CONV, key: `stop-${++this.#stopped}`, language: "en", timeoutMs: undefined },
      child: () => Promise.resolve(this.#agent),
      dockChanged: () => undefined,
      leftUnsent: () => undefined,
      cleared: (ack) => this.#stopAnswers(ack, before),
    });
    const stopping = Promise.allSettled([runtime.stopping, over]).then(() => {
      if (runtime.stopping === stopping) runtime.stopping = undefined;
    });
    runtime.stopping = stopping;
    await over;
    return undefined;
  }

  /** From here on a device puts back what it is told, and nothing that was sent before is still to be decided on. */
  #stopAnswers(ack: ServerMessage, before: readonly { readonly id: string; readonly key: string; readonly fromPerson: boolean }[]): void {
    const dropped = ack.t === "ack" ? (ack.dropped ?? []).map(({ id }) => id) : [];
    this.#dropped.push(...dropped);
    for (const { id, key, fromPerson } of before) {
      const state = this.store.commandState(key)?.state;
      const told = this.#dropped.filter((one) => one === key).length;
      const isBack = (state === "interrupted" && told === 1) || (state === "cancelled" && told === 0 && this.#deleted.has(id));
      const isOpen = fromPerson ? !(this.#got.includes(id) ? told === 0 : isBack) : false;
      if (isOpen) this.#leftOpen.push(`${id} ${state} ${told}`);
      this.#handedBackOfOthers ||= !fromPerson && told > 0;
    }
  }

  modelTakesOne(): boolean {
    const next = this.#queue.peek(["steer", "followUp"]);
    if (!next) return false;
    this.#queue.take(next);
    if ("custom" in next) {
      this.#notes -= 1;
      this.#notesExpected -= 1;
    } else {
      const { id } = next;
      this.#got.push(id!);
      const key = this.#sent.find((one) => one.id === id)?.key ?? "";
      this.#say(() => void this.runtime.handoff.landed([key]));
    }
    this.#keep(true);
    return true;
  }

  runEnds(): void {
    while (this.modelTakesOne());
    this.#running = false;
  }

  note(): void {
    this.#queue.push({ mode: "followUp", custom: { role: "custom", customType: "note", content: "n", display: false, timestamp: 0 } });
    this.#notes += 1;
    this.#notesExpected += 1;
  }

  get shown(): readonly TrackedQueuedItem[] {
    return this.runtime.queuedItems;
  }

  snapshot(): Snap {
    const name = ({ id, mode }: QueuedId) => `${id}:${mode}`;
    const waiting = this.#queue.waiting;
    const waits = (queue: MessageQueue) =>
      queue.waiting.map((place) => `${name(place)} ${queue.items.flatMap((item) => ("custom" in item || item.id !== place.id ? [] : [item.text])).join()}`);
    const next = new MessageQueue(() => undefined);
    next.restore(this.#stored);
    const texts = new Map(this.#queue.items.flatMap((item) => ("custom" in item ? [] : [[item.id, item.text] as const])));
    const places = ({ id, key }: { id: string; key: string }) =>
      Number(this.#got.includes(id)) +
      Number(waiting.some((item) => item.id === id)) +
      Number(["cancelled", "interrupted"].includes(this.store.commandState(key)?.state ?? ""));
    return {
      agent: waiting.map(name),
      shown: this.shown.map((item) => name({ id: item.id, mode: agentMode(item.mode) })),
      agentTexts: waiting.map(({ id }) => texts.get(id) ?? ""),
      waits: waits(this.#queue),
      stored: waits(next),
      shownTexts: this.shown.map((item) => item.rawMessage),
      publicModes: toPublicQueue(this.shown).map((item) => item.mode),
      twice: this.#got.filter((id, at) => this.#got.indexOf(id) !== at),
      misplaced: this.#sent.filter((one) => places(one) !== 1).map(({ id }) => id),
      handedBackOfOthers: this.#handedBackOfOthers,
      leftOpen: [...this.#leftOpen],
      toldFailed: [...this.#toldFailed],
      notes: this.#queue.items.filter((item) => "custom" in item).length,
      notesExpected: this.#notesExpected,
    };
  }

  close(): void {
    this.store.close();
    rmSync(this.dir, { recursive: true, force: true });
  }
}

function runQueueAction(app: QueueModelApp, a: Act): Promise<unknown> {
  const target = "index" in a ? app.shown[a.index]?.id : undefined;
  if ("index" in a && target === undefined) return Promise.resolve();
  switch (a.op) {
    case "enqueue":
      return app.enqueue(a.mode, a.text, a.fromPerson);
    case "edit":
      return app.mutate({ action: "edit", itemId: target!, text: a.text });
    case "delete":
      return app.mutate({ action: "delete", itemId: target! });
    case "steer_now":
      return app.mutate({ action: "steer_now", itemId: target! });
    case "reorder_reverse":
      return app.mutate({ action: "reorder", itemIds: app.shown.map((item) => item.id).reverse() });
    case "clear_all":
      return app.mutate({ action: "clear_all", keepSteer: a.keepSteer });
    case "stop":
      return app.sched.defer("user:stop", () => undefined).then(() => app.stop());
    case "model_takes_one":
      return app.sched.defer("model:takes", () => app.modelTakesOne());
    case "run_ends":
      return app.sched.defer("model:ends", () => app.runEnds());
    case "note":
      return app.sched.defer("extension:note", () => app.note());
  }
}

const queueHost = host<QueueModelApp, Act, unknown, Snap>({
  open: (ctx) => new QueueModelApp(ctx.bug),
  act: async (app, a) => {
    await app.sched.run(() => runQueueAction(app, a));
    await app.stored();
  },
  round: async (app, actions) => {
    const done = await app.sched.run(() => Promise.all(actions.map((a) => runQueueAction(app, a))));
    await app.stored();
    return done;
  },
  observe: (app) => app.snapshot(),
  scheduler: (app) => app.sched,
  close: (app) => app.close(),
});

export default test<Act, { next: number }, { queue: typeof queueHost }>({
  id: "message-queue",
  description: "the server's list and the agent's queue agree, whatever the person, the model and Stop do at the same time",
  maxSteps: 10,
  concurrency: 3,
  bug: BUG,
  hosts: { queue: queueHost },
  state: () => ({ next: 1 }),

  choices(w): Choice<Act>[] {
    const { shown } = w.snapshots.queue;
    const n = w.state.next;
    const out: Choice<Act>[] = [
      choice<Act>({ op: "enqueue", mode: "follow_up", text: "same words", fromPerson: true }, 3),
      choice<Act>({ op: "enqueue", mode: "steer", text: `s-${n}`, fromPerson: true }, 2),
      choice<Act>({ op: "enqueue", mode: "follow_up", text: `r-${n}`, fromPerson: false }, 2),
      choice<Act>({ op: "note" }, 1),
      choice<Act>({ op: "stop" }, 2),
      choice<Act>({ op: "run_ends" }, 1),
    ];
    if (shown.length > 0) {
      out.push(choice<Act>({ op: "edit", index: 0, text: `edited-${n}` }, 2));
      out.push(choice<Act>({ op: "edit", index: 0, text: "   " }, 1));
      out.push(choice<Act>({ op: "delete", index: 0 }, 2));
      out.push(choice<Act>({ op: "steer_now", index: shown.length - 1 }, 2));
      out.push(choice<Act>({ op: "reorder_reverse" }, 2));
      out.push(choice<Act>({ op: "clear_all", keepSteer: true }, 1));
      out.push(choice<Act>({ op: "clear_all", keepSteer: false }, 1));
      out.push(choice<Act>({ op: "model_takes_one" }, 3));
    }
    return out;
  },

  act(w, a) {
    w.state.next += 1;
    w.hosts.queue.send(a);
  },

  check(w) {
    const snap = w.snapshots.queue;
    assert(!/follow_up.*steer/.test(snap.publicModes.join()), "steers-first", `out of order: ${snap.publicModes.join()}`);
    expect(snap.shown, "both-sides-agree").toEqual([...snap.agent]);
    expect(snap.shownTexts, "the-model-reads-what-is-shown").toEqual([...snap.agentTexts]);
    expect(snap.stored, "a-new-process-finds-what-waits").toEqual([...snap.waits]);
    expect(snap.twice, "nothing-arrives-twice").toEqual([]);
    expect(snap.misplaced, "each-message-is-in-one-place").toEqual([]);
    expect(snap.leftOpen, "a-stop-leaves-nothing-open").toEqual([]);
    expect(snap.toldFailed, "its-sender-does-not-put-it-back-too").toEqual([]);
    assert(!snap.handedBackOfOthers, "stop-returns-only-the-persons", "Stop handed back a message that is not the person's");
    expect(snap.notes, "only-stop-drops-a-note").toEqual(snap.notesExpected);
  },
});
