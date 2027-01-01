// One conversation of an agent: pi-durable keeps it and makes its requests; this drives it. A run starts with a message
// and ends when nothing is left to answer, so it can hold several of Durable's: a queued message, a second try after
// an overflow, or an extension's objection each go on in the same run. Durable itself asks again after a failed answer.
// The rules are those of Pi's AgentSession (MIT), which Gooko's extensions and server are written for.

import type { AssistantMessage, ImageContent } from "@earendil-works/pi-ai";
import type { CompactionResult, ExtensionRunner } from "@earendil-works/pi-coding-agent";
import {
  AssistantEntry,
  createRegistry,
  type Harness,
  LiveDoc,
  type Registry,
  type Submission,
  type SubmissionId,
  type SubmissionRecord,
} from "@earendil-works/pi-durable";
import { compactCommand } from "../shared/compact-command.ts";
import { announce } from "./announce.ts";
import { Answers, callsOf, failedAnswer, unansweredBecause } from "./answers.ts";
import { bindExtensions, runCommand } from "./bind-extensions.ts";
import { Boundaries } from "./boundaries.ts";
import type { AgentEvent, AnswerOf, Disposition, QueueChange, QueuedId, QueuedPlace } from "./channel.ts";
import { type CompactOptionsGiven, Compactor } from "./compactor.ts";
import { Core, type CoreOptions, type CustomMessage, ctx, HARNESS } from "./core.ts";
import { cutOffResults, endLeftover, goOnNote, isUnfinished, type LeftRun, leftWithScript, takenBackNote } from "./cut-off.ts";
import { gaveWay } from "./giving-way.ts";
import { fitPrompt, fitResult } from "./images.ts";
import { Instructions } from "./instructions.ts";
import { LiveSource } from "./live-source.ts";
import type { ToolChoice } from "./loadout.ts";
import { compactionIn, MessageQueue, triggerOf, WaitingDoc } from "./message-queue.ts";
import { ModelChoice } from "./model-choice.ts";
import { customEntry, customInput, inputDraft, noteOf, saidInput } from "./notes.ts";
import { type OpenedStore, observe, openStore } from "./opened-store.ts";
import { Turn } from "./phase.ts";
import { type Given, Reading } from "./reading.ts";
import { withStream } from "./requests.ts";
import { Rests, restsOn } from "./rests.ts";
import { Retries } from "./retries.ts";
import { newRun, type Run } from "./run.ts";
import { Toolbox } from "./toolbox.ts";
import { entryDraft, messageDraft, type Transcript } from "./transcript.ts";

type Trigger = Parameters<ExtensionRunner["emitBeforeAgentStart"]>[0] & { readonly id?: string | undefined };
/** What the next requests of a run answer; "continue": what is there already. */
type Start = Given | "continue";

export interface PromptOptionsIn {
  readonly images?: readonly ImageContent[] | undefined;
  /** Its name and place among the waiting messages when a turn is running; refused then without it. */
  readonly queue?: (Omit<QueuedPlace, "id"> & { readonly id?: string }) | undefined;
  /** The question it answers: a turn that rests on it goes on with the answer, which the question's call then asks for. */
  readonly answers?: string | undefined;
  readonly source: "rpc" | "extension";
  /** Called as soon as it is known what becomes of the message. */
  readonly taken?: (disposition: Disposition) => void;
}

export interface SessionOptions extends CoreOptions {
  readonly file: string;
  readonly cwd: string;
  /** For a session that does not exist yet. */
  readonly id: string;
  readonly tools: ToolChoice;
  /** `goOn` comes next: a run with a script in it is left as it is until then. */
  readonly goesOn?: boolean | undefined;
  /** The size, by the model's window, at which a run is compacted between two of its requests; without it, Pi's own. */
  readonly compactAt?: ((contextWindow: number) => number) | undefined;
  /** The store takes nothing any more, or what it has is not known here: only a new process can go on. */
  readonly onBroken: (error: unknown) => void;
}

export class Session {
  readonly transcript: Transcript;
  readonly choice: ModelChoice;
  readonly #core: Core;
  readonly #harness: Harness;
  readonly #answers: Answers;
  readonly #retries: Retries;
  readonly #compactor: Compactor;
  readonly #tools: Toolbox;
  readonly #boundaries: Boundaries;
  readonly #rests: Rests;
  readonly #instructions: Instructions;
  readonly #turn = new Turn();
  /** Counts the person's Stops: a message on its way in when one comes is not begun. */
  #stops = 0;
  /** An extension ended the run, nobody else: what waits is answered all the same. */
  #goesOn = false;
  #idle = Promise.withResolvers<void>();
  /** The process is about to end (`close`). */
  #ends = false;
  isClosing = false;
  readonly live: LiveSource;
  readonly #queue: MessageQueue;
  readonly #reading: Reading;
  readonly #forNextTurn: CustomMessage[] = [];
  /** Notes sent during a turn that ask for no answer: they go in when it ends. */
  readonly #atTurnEnd: CustomMessage[] = [];

  /** The answer just given, until the run has decided what follows from it. */
  #answered: AssistantMessage | undefined;

  private constructor(options: SessionOptions, { harness, root, transcript, loaded }: OpenedStore, registry: Registry) {
    this.#harness = harness;
    this.transcript = transcript;
    const core = new Core(root, transcript, options);
    this.#core = core;
    this.live = new LiveSource(core, this.#turn);
    this.#turn.onChange = () => this.live.changed();
    this.#queue = new MessageQueue((waiting, taken) => core.emit({ type: "queue_update", waiting, ...(taken ? { taken } : {}) }));
    this.#reading = new Reading(core, this.#queue, {
      stopped: () => this.#stopped,
      stops: () => this.#stops,
      compact: (instructions, stops) => this.#compactByHand(instructions, stops),
      expand: (text) => this.#instructions.expand(text),
    });
    this.#rests = new Rests(harness, core);
    this.#boundaries = new Boundaries(core, { queue: this.#queue, stopped: () => this.#stopped, writeNotes: () => this.#writeNotes() });
    const organizes = (reason: string | undefined) => this.live.organizes(reason);
    this.#compactor = new Compactor(core, this.#turn, () => this.#becameIdle(), options.compactAt, organizes);
    this.#answers = new Answers(core, {
      signal: () => this.#run?.stop.signal,
      turn: () => this.#boundaries.turn,
      systemPrompt: () => this.#instructions.replacement,
      isCalled: () => this.#queue.isUrgent,
      finished: (answer) => this.#gotAnswer(answer),
    });
    this.#retries = new Retries(core, { waitAsked: () => this.#answers.waitAsked, failed: () => this.#failed(), again: () => this.#again() });
    core.runner = bindExtensions(core, options.cwd, {
      loadout: () => this.#tools.loadout,
      setModel: (model) => this.choice.setModel(model),
      setThinkingLevel: (level) => this.choice.setThinkingLevel(level),
      note: (message, options) => this.#sendCustom(message, options),
      say: (text, images, mode, expand) => this.prompt(text, { images, queue: mode && { mode }, source: "extension" }, expand),
      isIdle: () => this.#isIdle,
      getSignal: () => this.#boundaries.signal(this.#run?.stop.signal),
      abort: () => void this.abort(this.#goesOn || (this.#run !== undefined && !this.#stopped)),
      hasPendingMessages: () => this.pendingCount > 0,
      getContextUsage: () => this.#compactor.usage(),
      compact: ({ customInstructions, onComplete, onError, betweenTurns }: CompactOptionsGiven = {}) =>
        void (betweenTurns ? this.#compactor.betweenTurns(betweenTurns) : this.compact(customInstructions))
          .then(onComplete, (error) => onError?.(error))
          .catch(core.onProblem),
      getSystemPrompt: () => this.#instructions.text,
      getSystemPromptOptions: () => this.#instructions.base,
      executeTool: (callerId, name, args, options) => this.#tools.calls.execute(callerId, name, args, options),
    });
    this.#tools = new Toolbox(core, harness, registry, options.cwd, options.tools, {
      signal: () => this.#run?.stop.signal ?? AbortSignal.abort(),
      step: async (step) => {
        await core.tell((runner) => runner.emit(step as Parameters<ExtensionRunner["emit"]>[0]));
        if (step.type !== "tool_execution_update") core.emit(step as AgentEvent);
      },
      fit: (content) => fitResult(content, core),
      resting: () => this.restsOn !== undefined,
      rest: (callId) => this.#rest(callId),
      goesOn: (signal) => this.#rests.goesOn(signal),
      areLost: () => !this.#run || this.#turn.left !== undefined,
      rounds: { afterTools: () => this.#turnEnded(), beforeRequest: () => this.#retries.beforeRequest() },
    });
    this.#instructions = new Instructions(core, options.cwd, this.#tools.loadout, loaded, (sections) => this.#tools.install(sections));
    this.#instructions.prepare();
    this.choice = new ModelChoice(core, () => this.#instructions.prepare());
  }

  static async open(options: SessionOptions): Promise<Session> {
    const registry = createRegistry();
    let session: Session | undefined;
    const store = await openStore({
      ...{ file: options.file, cwd: options.cwd, id: options.id, registry },
      models: withStream(options.services.modelRuntime, (...request) => session!.#answers.stream(...request)),
      settings: () => (session ? { ...HARNESS, retry: session.#retries.policy } : HARNESS),
      onReport: ({ error }) => options.onProblem(error),
    });
    const { harness, root } = store;
    const opened = new Session(options, store, registry);
    session = opened;
    observe(store, {
      stored: (entries) => announce(entries, opened.#core, { answered: () => opened.#retries.reset(), asked: () => opened.#compactor.fits() }),
      // After all the entries: what is told of a failed answer reads it.
      committed: (changes) => opened.isStreaming && opened.#retries.saw(changes),
      onBroken: (error) => !opened.isClosing && options.onBroken(error),
    });
    await opened.live.follow(harness);
    opened.#queue.restore(await harness.snapshot(WaitingDoc, root.id, ctx));
    const live = await harness.snapshot(LiveDoc, root.id, ctx);
    if (options.goesOn) opened.#turn.left = leftWithScript(live);
    if (opened.#turn.left) return opened;
    const callId = restsOn(live);
    if (callId !== undefined) {
      opened.#rests.begin(callId);
      opened.#turn.to({ is: "resting", callId });
    } else if (live?.run) await endLeftover(harness, opened.#core);
    harness.resume();
    return opened;
  }

  // --- What there is ---

  get isStreaming(): boolean {
    return this.#run !== undefined;
  }

  get isCompacting(): boolean {
    return this.#compactor.running;
  }

  /** Messages that wait for the running turn. */
  get pendingCount(): number {
    return this.#queue.items.filter((item) => !("custom" in item)).length;
  }

  get waiting(): QueuedPlace[] {
    return this.#queue.places;
  }

  /** Whether somebody wrote something that the model is to read at its next step, or behind a `/compact` that waits for it. */
  get isSteered(): boolean {
    return this.#queue.items.some((item) => item.mode === "steer" && !("custom" in item) && !compactionIn(item));
  }

  /** The call a turn that rests waits for. */
  get restsOn(): string | undefined {
    return this.#turn.restsOn;
  }

  get #run(): Run | undefined {
    return this.#turn.run;
  }

  get #isIdle(): boolean {
    return !this.#run && !this.#compactor.running;
  }

  get #stopped(): boolean {
    return this.#run?.stop.signal.aborted === true;
  }

  // --- Extensions, tools and the system prompt ---

  /** The extensions hear their first event. They have nobody to ask here: a dialog is dismissed as soon as it opens. */
  async start(onError: Parameters<ExtensionRunner["onError"]>[0]): Promise<void> {
    const { runner } = this.#core;
    runner.setUIContext(runner.getUIContext(), "rpc");
    runner.onError(onError);
    await this.#core.tell(() => runner.emit({ type: "session_start", reason: "startup" }));
    runner.reportUnhandledMcpServers();
  }

  // --- Runs ---

  /** An answer is whole and about to be stored. */
  async #gotAnswer(message: AssistantMessage): Promise<void> {
    this.#answered = message;
    if (message.stopReason === "aborted") {
      // Durable keeps the text of an answer that was cut off if it finds it here.
      await this.#core.commit(async (tx) => {
        const live = await tx.doc(LiveDoc, this.#core.root.id);
        live.generation = { attempt: 1, ...live.generation, message: message as never };
      });
    }
    if (message.stopReason !== "error" && message.stopReason !== "length") this.#compactor.fits();
    this.#tools.install();
    this.#tools.calls.startRound(message.stopReason === "toolUse" ? callsOf(message) : []);
  }

  /** A message from the person or an extension. Resolves when the run it started is over, or once it is queued. */
  async prompt(text: string, options: PromptOptionsIn, expand = true, stops = this.#stops): Promise<void> {
    if (this.#turn.isEnding)
      return this.#turn.later(async () => (stops === this.#stops ? this.prompt(text, options, expand, stops) : options.taken?.("stopped")));
    if (options.answers !== undefined && options.answers === this.restsOn) {
      await this.choice.checkSignIn();
      if (options.answers === this.restsOn) return this.#takeUp(() => options.taken?.("resumed"));
    }
    const compaction = options.source === "rpc" && !options.images?.length ? compactCommand(text) : undefined;
    if (compaction && this.#run) return this.#wait({ text }, options);
    if (compaction) {
      const over = this.#compactByHand(compaction.instructions);
      options.taken?.("handled");
      return over;
    }
    if (expand && (await runCommand(this.#core.runner, text))) return options.taken?.("handled");
    if (this.#isHeldBack(options)) return;
    const said = await this.#core.runner.emitInput(
      text,
      options.images ? [...options.images] : undefined,
      options.source,
      this.#run ? options.queue?.mode : undefined,
    );
    if (said.action === "handled") return options.taken?.("handled");
    const images = said.action === "transform" ? (said.images ?? options.images) : options.images;
    const written = said.action === "transform" ? said.text : text;
    const prompt = expand ? this.#instructions.expand(written) : written;
    if (!this.#run || this.#turn.isEnding) await this.choice.checkSignIn();
    const admit = async (): Promise<void> => {
      if (this.#turn.isEnding) return this.#turn.later(admit);
      if (stops !== this.#stops) return options.taken?.("stopped");
      if (this.#isHeldBack(options)) return;
      if (this.#run) return this.#wait({ text: prompt, ...(images?.length ? { images } : {}) }, options);
      await this.#start({ messageType: "user", prompt, ...(images ? { images: [...images] } : {}), id: options.queue?.id }, () => options.taken?.("started"));
    };
    await admit();
  }

  /** No message begins a turn during a compaction: its sender hears so. */
  #isHeldBack({ taken }: PromptOptionsIn): boolean {
    if (!this.#compactor.running || this.#run) return false;
    if (!taken) throw new Error("The conversation is being compacted; send the message when that is over.");
    taken("compacting");
    return true;
  }

  /** Goes on with a turn its last agent died in; `taken`: whether there is something left to do in it. */
  async goOn(time: number, taken: (goesOn: boolean) => void): Promise<void> {
    if (this.#turn.isEnding) return this.#turn.later(() => this.goOn(time, taken));
    if (this.#run) return taken(true);
    if (this.restsOn) return this.#takeUp(() => taken(true));
    if (this.#turn.left) return this.#start({ messageType: "custom", message: goOnNote(time) }, () => taken(true), this.#turn.left);
    const stops = this.#stops;
    const mayBegin = () => stops === this.#stops && !this.#run && !this.#turn.isEnding;
    const answer = this.#core.lastMessage("assistant");
    // An answer that gave way goes on with what it gave way to, if that still waits.
    const isAsked = answer !== undefined && gaveWay(answer) && this.#reading.hasSteer;
    if (!isAsked && isUnfinished(this.transcript.messages)) {
      await this.#core.append(...cutOffResults(this.transcript.messages));
      if (!mayBegin()) return taken(this.#run !== undefined);
      return this.#start({ messageType: "custom", message: goOnNote(time) }, () => taken(true));
    }
    const left = await this.#reading.peek(["steer", "followUp"]);
    if (!left || !mayBegin()) return taken(this.#run !== undefined);
    this.#queue.take(left);
    await this.#start(triggerOf(left), () => taken(true));
  }

  /** For the running turn. Said to wait once it is in the store. */
  async #wait(message: { readonly text: string; readonly images?: readonly ImageContent[] }, { queue, taken }: PromptOptionsIn): Promise<void> {
    if (!queue) throw new Error("The agent is at work, and the message says nothing of waiting for it.");
    this.#queue.push({ ...queue, ...message });
    await this.#reading.keep();
    this.#answers.giveWay();
    taken?.("queued");
  }

  // --- A turn that rests on a question ---

  /** All that is left to do is a question: the turn is over until its person answers, and the process may go. */
  #rest(callId: string): void {
    const run = this.#run;
    if (!run) return;
    this.#rests.begin(callId);
    // Stopped, or a message waits: the question's call ends like the others, and the turn goes on from there.
    const goesOn = this.#stopped || this.#turn.isEnding || this.#queue.items.length > 0;
    if (goesOn) return void this.#rests.wake(false).catch(this.#core.onProblem);
    this.#turn.to({ is: "resting", callId });
    run.rested.resolve();
    this.#instructions.end();
    this.#tools.calls.endRound();
    for (const note of this.#atTurnEnd.splice(0)) void this.#writeAfterCalls(note).catch(this.#core.onProblem);
    this.#answers.settled();
    // The extensions hear nothing: to them the turn is still going on.
    this.#core.emit({ type: "agent_end", messages: [], willRetry: false });
    this.#core.emit({ type: "agent_settled", aborted: false });
    this.#becameIdle();
  }

  /** The person answered: the turn goes on with that. */
  async #takeUp(taken: () => void): Promise<void> {
    const run = newRun("answering");
    this.#turn.to({ is: "running", run });
    this.#tools.calls.goOn();
    taken();
    await this.#drive(run, async () => {
      await this.#began();
      // Told as at the start of any turn, after the answer: it may be another device and another day.
      this.#atTurnEnd.push(...(await this.#beforeStart({ messageType: "user", prompt: "" })));
      await this.#answeredAll(run, await this.#rests.wake(true));
    });
  }

  /**
   * Something else comes first: the question's call ends as unanswered, and the turn with it. False when a Stop (not an
   * extension) did that: what was to come `next` is stopped too, as the person saw one turn only.
   */
  async #endRest(next?: Run): Promise<boolean> {
    if (!this.restsOn) return true;
    // The call may have to ask the server what to end with, which it does only in a run that is not stopped.
    const run = newRun("answering");
    this.#turn.to({ is: "unasking", run, after: [] });
    this.#tools.calls.goOn();
    await this.#over(run, await this.#rests.wake(false));
    await this.#writeNotes();
    this.#tools.calls.endRun();
    const after = this.#turn.ended(next);
    // What came meanwhile goes after what ended the turn, which begins now.
    setImmediate(() => {
      for (const send of after) void send();
    });
    return !run.stop.signal.aborted || this.#goesOn;
  }

  /** A `/compact` the person sent. */
  async #compactByHand(instructions: string, stops = this.#stops): Promise<void> {
    const goesOn = await this.#endRest();
    await this.#endLeft();
    if (!goesOn || stops !== this.#stops) return this.#becameIdle();
    if (instructions || !this.#compactor.running) await this.#compactor.byHand(instructions || undefined, true).catch(() => undefined);
  }

  async #sendCustom(message: CustomMessage, options: { triggerTurn?: boolean; deliverAs?: "steer" | "followUp" | "nextTurn" } = {}): Promise<void> {
    if (options.deliverAs === "nextTurn") this.#forNextTurn.push(message);
    else if (options.triggerTurn && this.#turn.isEnding) await this.#turn.later(() => this.#sendCustom(message, options));
    else if (this.#run && options.triggerTurn !== false) this.#queue.push({ mode: options.deliverAs ?? "steer", custom: message });
    else if (options.triggerTurn) await this.#start({ messageType: "custom", message });
    else if (this.#run || this.#turn.left) this.#atTurnEnd.push(message);
    else if (this.restsOn) await this.#writeAfterCalls(message);
    else this.#core.write(customEntry(message));
  }

  /** Not between a call and its result: Durable stores it now, and places it once the call has one. */
  #writeAfterCalls(note: CustomMessage): Promise<unknown> {
    return this.#core.root.submit({ type: "write", entry: entryDraft(customEntry(note), this.transcript) }, ctx);
  }

  clearQueue(): Promise<QueuedId[]> {
    return this.#reading.clear();
  }

  async arrangeQueue(order: readonly QueueChange[]): Promise<AnswerOf<"arrange_queue">> {
    const arranged = await this.#reading.arrange(order);
    this.#answers.giveWay();
    return arranged;
  }

  /** `takesUp`: goes on with that run where its agent left it, instead of saying `trigger` to the model. */
  async #start(trigger: Trigger, onStarted?: () => void, takesUp?: LeftRun): Promise<void> {
    const run = newRun("preparing");
    if (!this.restsOn) this.#turn.to({ is: "running", run });
    else if (!(await this.#endRest(run))) run.stop.abort();
    this.#retries.reset();
    this.#goesOn = false;
    let first: Given | LeftRun;
    try {
      if (takesUp) this.#atTurnEnd.push(...(await this.#beforeStart(trigger)));
      first = takesUp ?? (await this.#prepare(trigger));
    } catch (error) {
      this.#turn.to({ is: "idle" });
      void this.#writeNotes();
      this.#becameIdle();
      throw error;
    }
    void this.#writeNotes();
    onStarted?.();
    await this.#drive(run, async () => {
      await this.#began();
      // The calls of its last answer have no results yet: nothing goes in between.
      if ("calls" in first) return this.#goOnWithScript(run, first);
      await this.#instructions.tell();
      await this.#go(await this.#withSteers(first));
    });
  }

  /** From `first`, which has Durable answer, until nothing is left to do or the turn rests. */
  async #drive(run: Run, first: () => Promise<void>): Promise<void> {
    try {
      await first();
      while (this.#run === run) {
        const next = this.#stopped ? undefined : await this.#whatNext();
        const late = next && !(next === "continue" && this.#stopped) ? next : await this.#endOr(run);
        if (late) await this.#go(late);
      }
    } finally {
      if (await this.#isOver(run)) await this.#settle(run);
    }
  }

  /** Ends the run, or returns what it goes on with: a message that came since it was last asked what waits. */
  async #endOr(run: Run): Promise<Start | undefined> {
    while (await this.#isOver(run)) {
      // Not after a Stop, nor in an agent that closes. From this look until no message can join the run nothing is awaited.
      const waits = this.#queue.items.length > 0 && !this.#ends && (!this.#stopped || this.#goesOn);
      if (!waits) return void (await this.#settle(run));
      // An extension ended what the model did, not what waits.
      if (this.#stopped) run.stop = new AbortController();
      const late = await this.#reading.take(["steer", "followUp"], () => this.#beforeNextRequest());
      if (!late) continue;
      await this.#began();
      return late;
    }
    return undefined;
  }

  /** What is noted and told as it ends. False when it failed beside a question, on which it rests now. */
  async #isOver(run: Run): Promise<boolean> {
    if (this.#run !== run) return false;
    this.#at(run, "closing");
    await this.#writeNotes();
    this.#tools.calls.endRun();
    if (this.#stopped) this.#ended(false);
    await this.#core.told;
    return this.#run === run;
  }

  /** The model is at work; said again when it goes on after an answer that had ended the work. */
  async #began(): Promise<void> {
    this.#boundaries.begin();
    await this.#core.tell((runner) => runner.emit({ type: "agent_start" }));
    // What was noted while it was prepared is of no turn.
    await this.#core.written;
    this.#core.emit({ type: "agent_start", after: this.transcript.getLeafEntry()?.id });
  }

  #ended(willRetry: boolean): void {
    void this.#core.tell((runner) => runner.emit({ type: "agent_end", messages: [...this.transcript.messages] }));
    this.#core.emit({ type: "agent_end", messages: [], willRetry });
  }

  /** What the extensions add to a turn that begins, or goes on after a rest. */
  async #beforeStart(trigger: Trigger): Promise<CustomMessage[]> {
    await this.#compactor.over();
    const { base } = this.#instructions;
    const { messages, systemPromptOptions } = await this.#core.tell((runner) => runner.emitBeforeAgentStart(trigger, base));
    this.#instructions.begin(systemPromptOptions, base);
    return messages.map(noteOf);
  }

  async #prepare(trigger: Trigger): Promise<Given> {
    await this.#endLeft();
    const last = this.#core.lastMessage("assistant");
    if (last) await this.#compactor.check(last, false);
    const said = await this.#beforeStart(trigger);
    const fitted = async (prompt: string, images: readonly ImageContent[] = []) => saidInput(await fitPrompt(prompt, images, this.#core), trigger.id);
    const input = trigger.messageType === "custom" ? customInput(trigger.message) : await fitted(trigger.prompt, trigger.images);
    const notes = [...this.#forNextTurn.splice(0), ...said];
    return { ...input, after: notes.map((note) => entryDraft(customEntry(note), this.transcript)) };
  }

  /** With what was written to be read now while the turn was starting, or before the last process died. */
  async #withSteers(first: Given): Promise<Start> {
    if (!this.#reading.hasSteer) return first;
    await this.#core.commit((tx) => this.#reading.place(tx, first));
    return (await this.#reading.take(["steer"])) ?? "continue";
  }

  /** Has Durable answer until the model has nothing more to do. */
  async #go(start: Start): Promise<void> {
    await this.#core.written;
    const run = this.#run!;
    this.#answered = undefined;
    const id = await this.#core.commit(async (tx) => {
      await this.#queue.keep(tx, this.#core.root.id, true);
      if (start === "continue") return this.#core.root.admit(tx, { type: "continue" });
      const { content, entry, after = [] } = start;
      const admitted = await this.#core.root.admit(tx, { type: "input", content, ...(entry ? { entry } : {}) });
      for (const draft of after) await tx.appendEntry(this.#core.root.id, draft);
      return admitted;
    });
    this.#at(run, "answering");
    if (this.#stopped) await this.#core.root.abort(ctx);
    await this.#answeredAll(run, [id]);
  }

  /** Until Durable is done with what it was given, or the turn rests: how the last of it ended. */
  async #over(run: Run, inputs: readonly SubmissionId[]): Promise<SubmissionRecord | undefined> {
    const end = (submission: Submission | undefined) => Promise.race([submission?.wait(ctx), run.rested.promise]);
    let last: Awaited<ReturnType<typeof end>>;
    for (const id of inputs) last = await end(await this.#harness.submission(id, ctx));
    // Messages handed over between two requests, also during this, may have had to begin anew: a tool ended the round for good.
    for (let asked = run.asked.shift(); asked; asked = run.asked.shift()) {
      last = await end(asked.submission);
      // Withdrawn by a Stop before it had its place.
      if (last?.status === "unanswered" && last.entry === undefined) await this.#core.append(inputDraft(asked.input));
    }
    this.#at(run, "between");
    return last ?? undefined;
  }

  async #answeredAll(run: Run, inputs: readonly SubmissionId[]): Promise<void> {
    const over = await this.#over(run, inputs);
    if (this.#run !== run) return;
    await this.#retries.told();
    await this.#core.told;
    if (this.#stopped) await this.#endWithout("Request was aborted", true);
    else if (!this.#answered && over?.status === "unanswered") await this.#endWithout(unansweredBecause(over), false);
  }

  /** Durable goes on with what it was doing; what cannot be done twice ends as cut off (`ToolCalls.explain`). */
  async #goOnWithScript(run: Run, left: LeftRun): Promise<void> {
    this.#tools.calls.startRound(callsOf(this.#core.lastMessage("assistant")), left);
    // The script goes on with the tools it started with.
    await this.#tools.allHere(run.stop.signal);
    this.#turn.left = undefined;
    this.#at(run, "answering");
    // Stopped meanwhile: before Durable is at work again, or the script would go on for a moment.
    const stopped = this.#stopped ? this.#core.root.abort(ctx) : undefined;
    this.#harness.resume();
    await stopped;
    await this.#answeredAll(run, left.inputs);
  }

  /** Nobody goes on with the run the last agent died in: it ends here. */
  async #endLeft(): Promise<void> {
    if (!this.#turn.left) return;
    await endLeftover(this.#harness, this.#core);
    this.#turn.left = undefined;
    void this.#writeNotes();
  }

  /** A turn that got no answer ends in one that says why, as one stopped while it was written does. */
  async #endWithout(reason: string, aborted: boolean): Promise<void> {
    const last = this.transcript.getBranch().findLast((entry) => entry.type === "message" && entry.message.role !== "system");
    const answered = this.#answered && last?.type === "message" && last.message.role === "assistant";
    if (!this.#core.model || answered) return;
    const message = failedAnswer(this.#core.model, reason, aborted);
    message.thinkingLevel = this.#core.thinkingLevel;
    await this.#answers.announce(message);
    this.#answered = message;
    await this.#core.commit((tx) => tx.appendEntry(AssistantEntry, this.#core.root.id, { model: [message] }));
  }

  /** Resolves once they are stored. */
  #writeNotes(): Promise<unknown> {
    if (!this.#turn.left) for (const note of this.#atTurnEnd.splice(0)) this.#core.write(customEntry(note));
    return this.#core.written;
  }

  /** The tools of an answer are done and the model is about to be asked again. */
  async #turnEnded(): Promise<undefined> {
    this.#tools.calls.endRound();
    await this.#core.told;
    const run = this.#run;
    if (!run) return undefined;
    const ending = this.#turn.isEnding;
    if (!ending) await this.#boundaries.turnOver(this.#answered);
    // The calls ended by themselves when the run was stopped; now the run does.
    if (this.#stopped || ending) return void this.#core.root.abort(ctx).catch(this.#core.onProblem);
    await this.#writeNotes();
    const input = await this.#reading.take(["steer"], () => this.#beforeNextRequest());
    if (!input) await this.#beforeNextRequest();
    else {
      const id = await this.#core.commit(async (tx) => {
        if (this.#stopped) return this.#reading.place(tx, input);
        await this.#queue.keep(tx, this.#core.root.id, true);
        return this.#core.root.admit(tx, { type: "input", ...input, whenBusy: "steer" });
      });
      const submission = id === undefined ? undefined : await this.#harness.submission(id, ctx);
      if (submission) run.asked.push({ input, submission });
    }
    return undefined;
  }

  async #beforeNextRequest(): Promise<void> {
    await this.#compactor.beforeRequest();
    // What an extension has to say of the compaction goes with that request.
    await this.#writeNotes();
    await this.#instructions.refresh();
  }

  /** The model has given its answer. What is left to do in this run, if anything? */
  async #whatNext(): Promise<Start | undefined> {
    const answer = this.#answered;
    const goOn = await this.#boundaries.turnOver(this.#answered);
    await this.#writeNotes();
    if (answer && answer.stopReason !== "error") {
      const cut = answer.stopReason === "length" ? callsOf(answer) : [];
      if (cut.length > 0) {
        for (const call of cut) await this.#core.append(messageDraft(await this.#tools.calls.refuseCut(call)));
        const steer = await this.#reading.take(["steer"], () => this.#beforeNextRequest());
        if (steer) return steer;
        await this.#beforeNextRequest();
        return "continue";
      }
      const madeWay = gaveWay(answer);
      const queued = await this.#reading.take(madeWay ? ["steer"] : ["steer", "followUp"], () => this.#beforeNextRequest());
      if (queued) return queued;
      if (goOn) return "continue";
      // Its person took the message back after the answer had made way for it. A Stop empties the queue before it stops.
      if (madeWay && !this.#stopped && !this.#queue.isCleared) return customInput(takenBackNote());
    }
    this.#ended(false);
    if (answer?.stopReason === "error") this.#retries.reset();
    const compacted = answer && (await this.#compactor.check(answer, true));
    const next = compacted ? "continue" : ((await this.#reading.take(["steer", "followUp"])) ?? (await this.#beforeSettling()));
    if (!next || (next === "continue" && this.#stopped)) return undefined;
    await this.#began();
    // What came meanwhile and may not wait goes with the request.
    return next === "continue" ? ((await this.#reading.take(["steer"])) ?? next) : next;
  }

  /** An answer failed, and Durable waits to ask for it again. */
  async #failed(): Promise<void> {
    const answer = this.#answered!;
    await this.#boundaries.turnOver(answer);
    await this.#writeNotes();
    this.#ended(true);
    this.#core.omit(answer);
  }

  /**
   * That wait is over. What came meanwhile and may not wait goes with the request, whose model and tools Durable has
   * settled by now: an extension that changes them here does so for the one after.
   */
  async #again(): Promise<void> {
    if (this.#stopped) return;
    this.#answered = undefined;
    await this.#began();
    const steer = await this.#reading.take(["steer"]);
    if (steer) await this.#core.commit((tx) => this.#reading.place(tx, steer));
    await this.#core.written;
  }

  /** The last word before the run ends: an extension may still object. */
  async #beforeSettling(): Promise<Start | undefined> {
    if (this.#stopped) return undefined;
    if (this.#run) this.#at(this.#run, "closing");
    return (await this.#boundaries.beforeSettling(this.#answered)) ? "continue" : this.#reading.take(["steer", "followUp"]);
  }

  #at(run: Run, at: Run["at"]): void {
    run.at = at;
    this.live.changed();
  }

  /** As Pi has it, `agent_settled` says that nothing goes on by itself: whoever hears it may stop this process. */
  async #settle(run: Run): Promise<void> {
    const aborted = run.stop.signal.aborted;
    this.#turn.to({ is: "settling", after: [] });
    this.#instructions.end();
    this.#answers.settled();
    let after: ReturnType<Turn["ended"]>;
    try {
      await this.#core.tell((runner) => runner.emit({ type: "agent_settled", aborted }));
      // One cut off by the end of its process is not over: the server has the next one go on with it.
      if (!this.#ends) this.#core.emit({ type: "agent_settled", aborted });
    } finally {
      after = this.#turn.ended();
    }
    for (const send of after) await send();
    this.#becameIdle();
  }

  #becameIdle(): void {
    if (!this.#isIdle) return;
    this.#idle.resolve();
    this.#idle = Promise.withResolvers();
    this.#compactor.whenFree();
  }

  /** The person's Stop. */
  stop(): Promise<void> {
    this.#stops += 1;
    return this.abort();
  }

  /** `goesOn`: what waits is answered all the same. */
  async abort(goesOn = false): Promise<void> {
    const run = this.#run;
    this.#goesOn = goesOn;
    this.#compactor.abort(goesOn);
    if (run) {
      run.stop.abort();
      // Tools end by themselves, each with its own word on it (`#turnEnded`).
      if (run.at === "answering" && (!this.#tools.calls.running || this.#tools.calls.onlyWaits)) await this.#core.root.abort(ctx);
    } else await this.#endLeft();
    if (!this.#isIdle) await this.#idle.promise;
  }

  // --- Compaction ---

  /** The person or an extension asks for a compaction. */
  async compact(instructions?: string, stops = this.#stops): Promise<CompactionResult> {
    await this.abort();
    if (!(await this.#endRest()) || stops !== this.#stops) {
      this.#becameIdle();
      throw new Error("Compaction cancelled");
    }
    return this.#compactor.byHand(instructions);
  }

  /** Ends what is going on and closes the file. `dismiss` ends what the extensions still ask the server. */
  async close(dismiss: () => void = () => {}): Promise<void> {
    this.#ends = true;
    this.#answers.close();
    // Left where it is, for the next agent to go on with: from here on nothing of it is stored, so nothing fails in it.
    const live = await this.#harness.snapshot(LiveDoc, this.#core.root.id, ctx);
    const left = !this.#stopped && (leftWithScript(live) !== undefined || restsOn(live) !== undefined);
    const closed = left ? this.#closeStore() : undefined;
    dismiss();
    await (closed ?? this.abort());
    await this.#core.tell((runner) => runner.emit({ type: "session_shutdown", reason: "quit" })).catch(this.#core.onProblem);
    if (!left) await this.#core.written.then(() => this.#closeStore());
  }

  #closeStore(): Promise<unknown> {
    this.isClosing = true;
    return this.#harness.close(ctx);
  }
}
