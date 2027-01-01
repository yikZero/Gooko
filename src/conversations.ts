// Runs each conversation's agent (src/agent/) and keeps its projection: the agent's entries copied into the app database
// by entry id, plus live (unstored) events for clients that are watching (docs/architecture.md, "Client protocol").
//
// Commands go through one dispatch queue per conversation: each waits for the child to be started and reconciled,
// then goes to the agent and waits for its reply (not for the model run) before the next one. Until the agent has a message,
// every device shows it waiting (`conversation-handoff.ts`); one waiting out a compaction is answered at once. Accepted
// commands are never replayed automatically after a crash: an accepted prompt that was not stored is reported as unsent.
// A turn that had begun goes on by itself, and what waited for it waits on (`conversation-resume.ts`).

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Model } from "@earendil-works/pi-ai";
import type { AgentEvent } from "./agent/channel.ts";
import { type Accepted, AgentProcess, NoAnswer } from "./agent/process.ts";
import { applyInputToAttention, applyPersistedEntriesToAttention, markAttentionKeyApplied } from "./attention/rules.ts";
import { answerError, clientError, type LocalText, pick } from "./client-errors.ts";
import { failedAck, REFUSALS, refusalError, restartingError } from "./command-refusals.ts";
import { contain, containIn } from "./contain.ts";
import { type AskOutcome, answeredCall, goesOnFrom, InTurnAsks, personWrites, waitsForAnswer } from "./conversation-asks.ts";
import {
  type CommandActor,
  composeLiveDraft,
  conversationLaunch,
  dedupeExtensionErrors,
  extensionErrorEntry,
  fitUnsent,
  holdToolTail,
  interruptUndelivered,
  isNestedToolEvent,
  LIVE,
  projectLiveEvent,
  reduceLiveDraft,
  reduceRetryStatus,
  roomWaitChanged,
  toolTailDue,
} from "./conversation-fit.ts";
import { Handoff } from "./conversation-handoff.ts";
import type { HostHooks, HostOptions, Launch } from "./conversation-hooks.ts";
import type { CommandInputMeta, MessageCommand, PreparedCommand } from "./conversation-input.ts";
import * as convInput from "./conversation-input.ts";
import { agentMode, changeQueue, isOwnWords, type QueueMutation, type TrackedQueuedItem, wholeMessage } from "./conversation-queue.ts";
import { adoptWaiting, fateOf, mayResume, resumeTurn, turnBegan } from "./conversation-resume.ts";
import * as runState from "./conversation-runs.ts";
import type { Listener, Runtime } from "./conversation-runtime.ts";
import * as rt from "./conversation-runtime.ts";
import { clearAgentQueue, dropQueued, isGivenBack, stopTurn, UNSENT_SHOWN_AFTER_MS } from "./conversation-stop.ts";
import { projectEntries } from "./entry-projection-batch.ts";
import { fitProjectedEntry, fitProjectedPage } from "./entry-projection-fit.ts";
import { loadPiImagesForFiles } from "./files/ingest.ts";
import { FileProjectionScanner } from "./files/projection.ts";
import { conversationMark, conversationSessionDir, type GookoHome, piEnv } from "./home.ts";
import { jobsDir } from "./jobs/jobs.ts";
import { isSubagent } from "./jobs/subagents.ts";
import { LiveDeltaCoalescer } from "./live-coalesce.ts";
import { log } from "./log.ts";
import { userEnv } from "./login-path.ts";
import { mainOf, personHome } from "./people.ts";
import { defaultMaxProcesses, ProcessRoom } from "./process-room.ts";
import type {
  ClientContext,
  Command,
  ConversationInfo,
  Dock,
  FileObject,
  HistoryAroundResponse,
  ProjectedEntry,
  QueuedMessage,
  ServerMessage,
} from "./protocol.ts";
import { loadPersonSettings } from "./settings.ts";
import { runningParts } from "./shared/draft-parts.ts";
import type { ThinkingLevel } from "./shared/thinking.ts";
import { opensTurn } from "./shared/turn-start.ts";
import type { ConversationRow, EntryRow, Kind, Store } from "./store.ts";
import { type SyncedTo, TurnTeller } from "./turn-live.ts";

export type { CommandActor, SettledRun } from "./conversation-fit.ts";
export type { HostHooks, HostOptions, Launch } from "./conversation-hooks.ts";
export type { CommandInputMeta } from "./conversation-input.ts";

/** Events after which Pi has stored something new. */
const STORED = new Set(["message_end", "agent_settled", "compaction_end", "entry_appended"]);

const OWNER_ACTOR: CommandActor = { kind: "owner" };

export class ConversationHost {
  readonly #home: GookoHome;
  readonly #fileScanner: FileProjectionScanner;
  readonly #store: Store;
  readonly #turns: TurnTeller;
  readonly #options: HostOptions;
  readonly #runtimes = new Map<string, Runtime>();
  /** Commands recorded during this server run and not yet handed to Pi. */
  readonly #inFlight = new Set<string>();
  #draining = false;
  readonly #room: ProcessRoom;
  readonly #asks: InTurnAsks;
  #asksHeld = false;
  #hooks: HostHooks = {};
  readonly #listWatchers = new Set<(conversations: ConversationInfo[]) => void>();
  readonly #liveCoalescer = new LiveDeltaCoalescer((id, event) =>
    this.#emitBroadcast(id, (epoch, seq) => ({ t: "live", conversation: id, epoch, seq, event })),
  );
  #models?: { at: number; list: readonly Model<string>[] };
  /** Counts sign-in changes: a child started before the last one may list models it can no longer (or not yet) use. */
  #signIns = 0;
  readonly #recycle = (id: string) => this.recycle(id);

  constructor(home: GookoHome, store: Store, options: HostOptions) {
    this.#home = home;
    this.#store = store;
    this.#turns = new TurnTeller(home, store, (id) => void this.#queueSync(id));
    this.#fileScanner = new FileProjectionScanner(home, store, store.files.db, {
      onEntryUpdated: (convId, entryId, mediaRev) => this.#broadcastEntryUpdated(convId, entryId, mediaRev),
      onFilesArchived: (convId, entryId) => store.indexEntryFiles(convId, entryId),
    });
    this.#options = options;
    this.#room = new ProcessRoom({
      limit: options.maxProcesses ?? defaultMaxProcesses(),
      runtimes: this.#runtimes,
      conversation: (id) => store.conversation(id),
      awaitsJob: (id) => this.#hooks.awaitsJob?.(id) ?? false,
      reclaim: (id) => this.#reclaim(id),
      waitChanged: (runtime) => {
        this.#hooks.roomWaitChanged?.();
        this.#sayState(runtime);
      },
    });
    const changed = (id: string) => {
      this.broadcastDock(id);
      this.#hooks.runningChanged?.(id);
    };
    const pushDue = (id: string, callId: string) => this.#hooks.askPushDue?.(id, callId);
    this.#asks = new InTurnAsks(store.attention, { waitMs: options.askWaitMs, pushGraceMs: options.askPushGraceMs, changed, pushDue });
  }

  /** Holds an `ask_user` call in its running turn until it is answered (src/conversation-asks.ts); parked at once while held. */
  waitForAnswer(id: string, callId: string): Promise<AskOutcome> {
    if (this.#draining || this.#asksHeld || !this.isRunning(id)) return Promise.resolve({ status: "awaiting_owner_response" });
    // A message of the person's already waits in Pi's queue: the card gives way to it now, not after the wait.
    const queued = this.#runtimes.get(id)?.queuedItems.find((item) => personWrites({ origin: item.origin ?? "owner", intent: item.intent }));
    if (queued && this.#store.attention.resolve(callId, "superseded", queued.commandKey)) return Promise.resolve({ status: "superseded" });
    return this.#asks.wait(id, callId);
  }
  /** The `ask_user` call waiting in the conversation's turn, if one is. */
  readonly askWaiting = (id: string): string | undefined => this.#asks.waiting(id);
  /** A card its agent goes on without (`keep_working`) was opened: its person is told if it stays open. */
  readonly askedMeanwhile = (id: string, callId: string): void => this.#asks.pushLater(id, callId);
  /** The command `key` is on its way to the agent now. */
  readonly isHandedOver = (id: string, key: string): boolean => this.#runtimes.get(id)?.inFlight?.item.commandKey === key;
  /** An update holds new work: cards waiting in their turns are parked, and later ones park at once. */
  holdAsks(on: boolean): void {
    this.#asksHeld = on;
    if (on) this.#asks.park();
  }

  setHooks(hooks: HostHooks): void {
    this.#hooks = hooks;
  }

  create(id: string, kind: Kind, cwd: string, title: string, userId: string): void {
    this.#store.upsertConversation({ id, kind, cwd, title, userId, ownerConversation: kind === "main" ? id : mainOf(userId) });
    this.listChanged();
  }

  #toConversationInfo(row: ConversationRow): ConversationInfo {
    return rt.buildConversationInfo(row, this.#runtimes.get(row.id), this.#hooks.enrich?.(row));
  }

  list(): ConversationInfo[] {
    return this.#store.listActiveConversations().map((row) => this.#toConversationInfo(row));
  }

  conversationInfo(id: string): ConversationInfo | undefined {
    const row = this.#store.conversation(id);
    return row ? this.#toConversationInfo(row) : undefined;
  }

  /** Whether it waits for room for its process (src/process-room.ts). */
  readonly awaitsRoom = (id: string): boolean => this.#runtimes.get(id)?.awaitingRoom === true;

  /** Client context that most recently sent a message/command to this conversation. */
  lastClient(id: string): ClientContext | undefined {
    return this.#runtimes.get(id)?.lastClient;
  }

  /** Most recent actor that drove a settled turn in this conversation. */
  lastTurnActor(id: string): CommandActor | undefined {
    return this.#runtimes.get(id)?.lastTurnActor;
  }

  isOwnerDriving(id: string): boolean {
    return this.runningActors(id).some((a) => a.kind === "owner" && !a.continuation);
  }

  /** Who drove the turn running now, as a settled turn reports its `actors`; none while nothing runs. */
  runningActors(id: string): readonly CommandActor[] {
    const run = runState.activeRunOf(this.#runtimes.get(id)?.runs);
    return run ? runState.runActorsFromCommands(this.#store.commandsForRun(run.id)).actors : [];
  }
  setLastClient(id: string, client: ClientContext | undefined): void {
    if (client) this.#runtime(id).lastClient = client;
  }

  /** Called with the full list whenever a conversation is added, changes setup status or starts / stops running. */
  watchList(watcher: (conversations: ConversationInfo[]) => void): () => void {
    this.#listWatchers.add(watcher);
    return () => this.#listWatchers.delete(watcher);
  }

  listChanged(): void {
    this.#room.wake(); // a folder that was being set up may be there
    if (this.#listWatchers.size === 0) return;
    const list = this.list();
    for (const watcher of [...this.#listWatchers]) watcher(list);
  }

  /** The owner looked at it. */
  markRead(id: string): void {
    if (this.#store.setUnread(id, false)) this.listChanged();
  }

  /**
   * Chooses the model (provider/id) and thinking level of a conversation: applied now if its Pi is running (through
   * its queue), else when it next starts.
   */
  async setModel(id: string, model: string, thinking?: string): Promise<void> {
    if (this.#draining) throw restartingError();
    const row = this.#store.conversation(id);
    if (!row || (row.status === "archived" && row.kind !== "session")) throw refusalError(REFUSALS.noConversation(id), "not_found");
    const [provider, ...rest] = model.split("/");
    if (!provider || rest.length === 0) throw clientError(`Model must be in provider/id format: ${model}`, `模型格式应为「服务商/模型名」：${model}`);
    const runtime = this.#runtime(id);
    if (runtime.retired && row.status !== "archived") throw refusalError(REFUSALS.archiving, "conflict");
    runtime.pending += 1;
    // In the conversation's queue, after a start in progress: never skipped, never between a prompt and its hand-off.
    const job = runtime.dispatch
      .then(async () => {
        await runtime.starting?.catch(() => undefined);
        // One marked to relaunch does not know the models of a new sign-in.
        const agent = runtime.stale && runtime.agent?.running ? await this.#ensure(id) : runtime.agent;
        // The level stays the one that was chosen, also for a model that thinks less: the next one may think as much.
        const chosen = thinking ?? this.#store.conversation(id)?.thinking ?? undefined;
        let notified = false;
        if (agent?.running && runState.isProcessReady(runtime.process)) {
          // Pi validates it; only an accepted choice is saved. What is shown is the thinking level Pi actually applied.
          const state = await rt.borrowAgent(runtime, () => rt.setAgentModel(agent, model, chosen), this.#recycle);
          runtime.model = state.model ? `${state.model.provider}/${state.model.id}` : model;
          runtime.thinkingLevel = state.thinkingLevel;
          this.#store.setModel(id, runtime.model, chosen ?? null);
          this.#sayState(runtime);
        } else {
          // Asking for the list may start a Pi: not to change only how much it thinks.
          const known = model === row.model ? undefined : await this.availableModels();
          if (known && !known.some((m) => `${m.provider}/${m.id}` === model))
            throw clientError(`Model not found: ${model}`, `找不到这个模型：${model}`, "not_found");
          this.#store.setModel(id, model, chosen ?? null);
          // Listing the models may have started this very conversation (main): apply it now; otherwise show it.
          const started = runtime.agent;
          if (started?.running && runState.isProcessReady(runtime.process)) {
            await rt.borrowAgent(runtime, () => this.#applyModel(id, started), this.#recycle);
            notified = true;
          } else {
            runtime.model = model;
            runtime.thinkingLevel = chosen ?? runtime.thinkingLevel;
            this.#sayState(runtime);
          }
        }
        if (!notified && row.kind !== "run") this.listChanged();
      })
      .finally(() => (runtime.pending -= 1));
    runtime.dispatch = job.catch(() => undefined);
    await job;
  }

  /** Models Pi can use (asked from a running child, starting Gooko's main conversation if none runs). Cached 10 min or until sign-ins change. */
  async availableModels(): Promise<readonly Model<string>[]> {
    if (this.#models && Date.now() - this.#models.at < 10 * 60_000) return this.#models.list;
    const signIns = this.#signIns;
    const ready = [...this.#runtimes.values()].find(
      (r) => runState.isProcessReady(r.process) && r.agent?.running && r.signIns === signIns && !r.stale && !r.retired,
    );
    const runtime = ready ?? this.#runtime(mainOf(this.#store.accounts.owner().id));
    const agent = await this.#ensure(runtime.id);
    if (runtime.agent !== agent || !runState.isProcessReady(runtime.process)) return this.availableModels(); // stopped just now
    const { models } = await rt.borrowAgent(runtime, () => agent.call({ type: "get_models" }), this.#recycle);
    if (signIns === this.#signIns && runtime.signIns === signIns) this.#models = { at: Date.now(), list: models };
    else {
      // A list from before a sign-in: a child started since says what there is, unless this one is busy.
      runtime.stale ||= runtime.signIns !== this.#signIns;
      if (runtime.process !== "compacting" && !runState.hasActiveRun(runtime.runs)) return this.availableModels();
    }
    return models;
  }

  forgetModels(): void {
    this.#models = undefined;
    this.#signIns += 1;
  }

  /** Brings the child's model and thinking level in line with what is chosen for the conversation. */
  async #applyModel(id: string, agent: AgentProcess): Promise<void> {
    const row = this.#store.conversation(id);
    const runtime = this.#runtime(id);
    const model = row?.model && row.model !== runtime.model ? row.model : undefined;
    // A new model comes with a level of Pi's own, so the chosen one is said again.
    if (!model && (!row?.thinking || row.thinking === runtime.thinkingLevel)) return;
    const { thinkingLevel } = await rt.setAgentModel(agent, model, row?.thinking ?? undefined);
    // The chosen level may be more than the model has: then nothing changed.
    if (!model && thinkingLevel === runtime.thinkingLevel) return;
    if (model) runtime.model = model;
    runtime.thinkingLevel = thinkingLevel;
    this.#sayState(runtime);
    if (row?.kind !== "run") this.listChanged();
  }

  /** Whether the conversation is running a turn now (a run is `starting` or `streaming`). */
  isRunning(id: string): boolean {
    return runState.hasActiveRun(this.#runtimes.get(id)?.runs);
  }

  /** `TurnTeller.answeredEnds`. */
  readonly answeredEnds = (id: string): Promise<void> | undefined => this.#turns.answeredEnds(this.#runtime(id));
  /** Whether a turn has ended and is still being settled (stored, reported) before the conversation counts as stopped. */
  readonly isSettling = (id: string): boolean => runState.hasSettlingRun(this.#runtimes.get(id)?.runs);
  /** Whether a conversation other than `id` and `except` is running a turn now. */
  readonly othersRun = (id: string, except: ReadonlySet<string>): boolean => rt.othersRun(this.#runtimes.values(), id, except);
  /** When the active run opened (ms); undefined when none is starting or streaming. */
  readonly runStartedAt = (id: string): number | undefined => runState.activeRunOf(this.#runtimes.get(id)?.runs)?.startedAt;
  isBusy(id: string): boolean {
    return rt.isRuntimeBusy(this.#runtimes.get(id), false);
  }
  isBusyForBackgroundClaim(id: string): boolean {
    return rt.isRuntimeBusy(this.#runtimes.get(id), true);
  }
  beginBackgroundRun(id: string): string | undefined {
    const row = this.#store.conversation(id);
    const r = this.#runtimes.get(id);
    if (this.#draining || !row || row.status === "archived" || !r?.agent?.running || r.process !== "ready" || this.isBusyForBackgroundClaim(id)) {
      return undefined;
    }
    const run = runState.beginStartingRun(r.runs, "background", this.#store.lastSeq(id));
    if (!run) return undefined;
    this.#turnChanged(r);
    return run.id;
  }
  cancelBackgroundRunIfStarting(id: string): void {
    const r = this.#runtimes.get(id);
    if (!r || rt.cancelOrClaimBackgroundRun(r, this.#store) !== "cancelled") return;
    this.#turnChanged(r);
    this.#room.wake();
  }

  /** The environment the conversation's live Pi child was started with; undefined when none runs. */
  launchEnv(id: string): Readonly<Record<string, string>> | undefined {
    return this.#runtimes.get(id)?.agent?.running ? this.#runtimes.get(id)?.agent?.env : undefined;
  }

  /** Process group ID of the conversation's live Pi child process (used to exclude it from archive external-proc checks). */
  pgid(id: string): number | undefined {
    return this.#runtimes.get(id)?.agent?.running ? this.#runtimes.get(id)?.agent?.pid : undefined;
  }

  /**
   * Runs one of the bridge's own slash commands (e.g. `/gooko-wake`) in the conversation, through its dispatch queue.
   * Not a user message: Pi hands it to the extension (disposition "handled") and stores nothing for it.
   * Resolves false when it was skipped (draining, a disabled person) rather than run.
   */
  async internal(id: string, slashCommand: string, timeoutMs?: number): Promise<boolean> {
    // A disabled person's conversations take no wake-ups (src/gooko.ts beforeCommand keeps their commands out).
    if (this.#draining || this.#store.accounts.user(this.#store.conversation(id)?.userId ?? "")?.status !== "active") return false;
    const runtime = this.#runtime(id);
    if (runtime.retired) return false;
    runtime.pending += 1;
    const job = runtime.dispatch
      .then(async () => {
        // Draining (or retired) may have begun while it waited behind a turn.
        if (this.#closedTo(runtime)) return false;
        const agent = await this.#ensure(id).catch((error) => {
          if (this.#closedTo(runtime)) return undefined; // while it waited for room
          throw error;
        });
        if (!agent) return false;
        this.#touch(id);
        await agent.call({ type: "prompt", message: slashCommand }, timeoutMs);
        return true;
      })
      .finally(() => {
        runtime.pending -= 1;
        this.#room.wake();
      });
    runtime.dispatch = job.catch(() => undefined);
    return await job;
  }

  exists(id: string): boolean {
    return Boolean(this.#store.conversation(id));
  }

  /** Hears what comes of a conversation from now on. `turn`: as one value, instead of `live` and `entry` (`SubscribeSpec.turn`). */
  watchConversation(id: string, listener: Listener, turn?: boolean): () => void {
    const runtime = this.#runtime(id);
    return rt.watch(runtime, listener, turn, () => {
      if (runtime.retired && !runtime.agent?.running && !rt.isWatched(runtime)) this.#runtimes.delete(id);
    });
  }

  /** Subscriptions for one conversation: snapshot first, then live and stored events. */
  subscribe(id: string, listener: Listener, since?: { readonly seq: number; readonly entryId: string; readonly mediaRev?: number }): () => void {
    // Build snapshot (flushing any coalesced delta) BEFORE adding the listener so the new subscriber never sees a live delta ahead of its snapshot.
    const snap = this.snapshot(id, since);
    const off = this.watchConversation(id, listener);
    listener(snap);
    return off;
  }
  snapshot(id: string, since?: { readonly seq: number; readonly entryId: string; readonly mediaRev?: number }, turn?: boolean): ServerMessage {
    this.#liveCoalescer.flush(id);
    const runtime = this.#runtime(id);
    const dock = this.#buildDock(id);
    const draft = turn ? { ...rt.emptyDraft(), dock } : composeLiveDraft(runtime.draft, dock);
    const say: rt.SnapshotWords = { entries: (rows) => this.#project(id, rows), info: (row) => this.#toConversationInfo(row) };
    const snap = rt.buildSnapshotMessage(id, runtime, this.#store, draft, fitUnsent(this.#store.unsentMessages(id)), say, since);
    return turn ? rt.turnSnapshot(snap, runtime, dock) : snap;
  }

  dismissInterrupted(id: string, keys: readonly string[]): void {
    this.#store.dismissInterrupted(id, keys);
    this.#sendSnapshot(id);
  }

  /** What is unsent changed: whoever watches gets the conversation anew. */
  #sendSnapshot(id: string): void {
    const runtime = this.#runtimes.get(id);
    if (runtime) rt.tellAnew(runtime, (turn) => this.snapshot(id, undefined, turn));
  }

  /** A Stop left messages of the person's unsent. The device that stopped takes them back at once: only what is left after a moment is shown. */
  #showUnsentLeft(id: string): void {
    setTimeout(() => {
      if (!this.#draining && this.#store.unsentMessages(id).length > 0) this.#sendSnapshot(id);
    }, UNSENT_SHOWN_AFTER_MS).unref();
  }

  /** Broadcasts updated pending notes / queue state to subscribed clients. */
  notifyNotesChanged(id: string): void {
    this.broadcastDock(id);
  }

  async updateQueue(id: string, mutation: QueueMutation): Promise<{ ok: true; alreadySent: boolean; queue: QueuedMessage[]; removed?: QueuedMessage[] }> {
    if (this.#draining) throw restartingError();
    const runtime = this.#runtime(id);
    if (runtime.retired) throw refusalError(REFUSALS.archiving, "conflict");
    const resolvedMutation = rt.resolveQueueMutationFiles(this.#store, id, mutation);
    runtime.pending += 1;
    const job = runtime.dispatch
      .then(async () => {
        const { agent } = runtime;
        if (!agent?.running || !runState.isProcessReady(runtime.process)) {
          this.broadcastDock(id); // what waited went with its turn
          return { ok: true as const, alreadySent: resolvedMutation.action !== "clear_all", queue: [] };
        }
        try {
          const input = { home: this.#home, store: this.#store, agent, conversationId: id, queue: runtime, mutation: resolvedMutation };
          const { alreadySent, withdrawn } = await changeQueue(input);
          if (mutation.action === "delete" && mutation.giveBack) this.#showUnsentLeft(id);
          return { ok: true as const, alreadySent, queue: rt.publicQueue(runtime), removed: withdrawn.map(wholeMessage) };
        } finally {
          this.broadcastDock(id);
        }
      })
      .finally(() => (runtime.pending -= 1));
    runtime.dispatch = job.catch(() => undefined);
    return await job;
  }

  history(id: string, beforeSeq: number, limit = 50): ProjectedEntry[] {
    return this.#project(id, rt.alignedEntries(this.#store, id, Math.max(1, Math.min(limit, 200)), beforeSeq));
  }

  historyAround(id: string, anchorSeq: number, before = 25, after = 25): HistoryAroundResponse {
    const row = this.#store.conversation(id);
    if (!row) throw refusalError(REFUSALS.noConversation(id), "not_found");
    const project = (rows: readonly EntryRow[], fit: (entries: ProjectedEntry[]) => ProjectedEntry[]) => this.#project(id, rows, fit);
    return rt.buildHistoryAround(this.#store, this.#runtimes.get(id), row, { anchorSeq, before, after }, project, this.#toConversationInfo(row));
  }

  #project(id: string, rows: readonly EntryRow[], fit: (entries: ProjectedEntry[]) => ProjectedEntry[] = fitProjectedPage): ProjectedEntry[] {
    const fileRefs = this.#fileScanner.resolve(id, rows);
    return fit(projectEntries(this.#home, this.#store, id, rows, fileRefs));
  }

  #broadcastEntryUpdated(id: string, entryId: string, mediaRev: number): void {
    const runtime = this.#runtimes.get(id);
    const row = runtime && rt.isWatched(runtime) ? this.#store.entryById(id, entryId) : undefined;
    if (!runtime || !row) return;
    const entry = fitProjectedEntry(projectEntries(this.#home, this.#store, id, [row])[0]!);
    const frame = (epoch: number, seq: number) => ({ t: "entry_updated" as const, conversation: id, epoch, seq, mediaRev, entry });
    this.#broadcast(id, frame);
    this.#turns.tell(runtime, frame);
  }

  /**
   * Runs a client command once per idempotency key. `answerWhenHeld` (a device's send): answered "accepted" as soon as it
   * waits out a compaction or for room, so its composer is free; Gooko's own callers wait for the hand-off's
   * answer unless they pass a function, which gets a failure that came after that early answer.
   */
  async command(
    key: string,
    id: string,
    command: Command,
    client?: ClientContext,
    actor: CommandActor = OWNER_ACTOR,
    answerWhenHeld: boolean | ((late: ServerMessage) => void) = false,
    meta?: CommandInputMeta,
  ): Promise<ServerMessage> {
    const refuse = (text: LocalText, extra?: { restarting?: true }) => failedAck(key, pick(text, client?.language), extra);
    // A key seen before is answered from its record first (a retry after a lost answer), before any refusal.
    const previous = this.#store.commandState(key);
    if (previous) return convInput.previousCommandAck(key, id, previous, this.#inFlight, this.#runtimes.get(id)?.handoff, client?.language);
    if (this.#draining) return refuse(REFUSALS.restarting, { restarting: true });
    const row = this.#store.conversation(id);
    const writes = row?.kind === "session" && command.type !== "abort" && command.type !== "answer" && !meta?.onlyIfRunning && !meta?.onlyIfOpen;
    if (!row || (row.status === "archived" && !(writes && this.#hooks.revive))) return refuse(REFUSALS.noConversation(id));
    // A folder being set up again: what is sent waits for it (src/process-room.ts). A new session's first message goes first.
    if (row.status === "preparing" && !(writes && !this.#store.hasFirstMessage(id))) return refuse(REFUSALS.preparing);
    if (row.status === "failed") return refuse(REFUSALS.setupFailed(row.error ?? ""));
    const runtime = this.#runtime(id);
    const closing = writes && runtime.retired && row.status !== "archived" ? this.#hooks.closing?.(id) : undefined;
    if (closing !== undefined) return closing.then(() => this.command(key, id, command, client, actor, answerWhenHeld, meta));
    if (runtime.retired && row.status !== "archived") return refuse(REFUSALS.archiving);
    const blocked = this.#hooks.beforeCommand?.(id, command, actor);
    if (blocked) return refuse(blocked);
    // A tapped quick reply answers the turn it was offered under, not one that came after.
    if (command.type === "prompt" && command.next && this.#buildDock(id).next?.callId !== command.next) return refuse(REFUSALS.nextGone);
    // Two-phase answer claim: claim the open question/update at admission before recording or handing off.
    if (command.type === "answer") {
      const claim = this.#store.attention.claimForAnswer(id, command.request, key, { silentChanged: true });
      if (!claim.ok) return refuse(claim.reason === "submitting" ? REFUSALS.answerSubmitting : REFUSALS.answerNotOpen);
    }
    let prepared: PreparedCommand | undefined;
    let resolvedFiles: readonly FileObject[] | undefined;
    try {
      if (command.type !== "abort" && command.type !== "answer" && command.fileIds?.length) {
        resolvedFiles = this.#store.files.resolveOwned(row.userId, command.fileIds);
      }
      prepared = command.type === "abort" ? undefined : convInput.prepareCommandInput(this.#home, key, id, command, actor, client, meta, resolvedFiles);
    } catch (error) {
      if (command.type === "answer") this.#store.attention.releaseAnswerClaim(command.request, key, { silentChanged: true });
      return failedAck(key, answerError(error, { language: client?.language, what: command.type, user: row.userId, conversation: id }).message);
    }
    const stored =
      command.type === "answer" && client?.language
        ? { ...command, language: client.language }
        : { ...command, ...(resolvedFiles?.length ? { files: resolvedFiles } : {}), ...(prepared?.said ? { said: prepared.said } : {}) };
    const gone = row.status === "archived" ? this.#hooks.revive?.(id) : undefined; // last: a message refused above takes nothing up
    if (gone) return refuse(gone);
    // Recorded between the lookup above and here by a concurrent retry with the same key.
    if (!this.#store.recordCommand(key, id, stored, prepared?.recordMeta)) {
      if (command.type === "answer") this.#store.attention.releaseAnswerClaim(command.request, key, { silentChanged: true });
      return { t: "ack", key, status: "duplicate" };
    }
    // An answer to the card waiting in the turn is that call's result, never handed to Pi or shown as sent.
    if (command.type === "answer" && this.#asks.waiting(id) === command.request)
      return this.#asks.answerCommand(this.#store, runState.activeRunOf(runtime.runs)?.id, id, key, command);
    const fromPerson = actor.kind === "owner" && !actor.continuation && Boolean(client);
    if (command.type !== "abort" && command.type !== "answer" && fromPerson && prepared?.intent === "chat" && row.kind !== "run")
      this.#hooks.ownMessage?.(row, command.message);
    this.#inFlight.add(key);
    // Stop does not wait behind a prompt hand-off (minutes, while Pi compacts); nothing queued before it is handed over.
    if (command.type === "abort") {
      runtime.stopEpoch += 1;
      runState.markActiveRunAborted(runtime.runs, actor);
      const stopped = runState.activeRunOf(runtime.runs);
      if (stopped) this.#store.openTurns.close(id, stopped.id); // for good, whatever happens before it has ended
      runtime.pending += 1;
      // A device has its messages back once the queue is empty: the agent answers only when the turn is over, minutes later at worst.
      const { promise: answered, resolve: cleared } = Promise.withResolvers<ServerMessage>();
      const over = stopTurn({
        runtime,
        store: this.#store,
        id,
        key,
        language: client?.language,
        timeoutMs: this.#options.stopTimeoutMs,
        child: () => this.#ensure(id, false).finally(() => this.#touch(id)), // Stop is for the child there is
        dockChanged: () => this.broadcastDock(id),
        leftUnsent: () => this.#showUnsentLeft(id),
        cleared,
      }).finally(() => {
        this.#inFlight.delete(key);
        runtime.pending -= 1;
        this.#room.wake();
      });
      // Until every Stop is through: a second one may end before the first.
      const stopping = Promise.allSettled([runtime.stopping, over]).then(() => {
        if (runtime.stopping === stopping) runtime.stopping = undefined;
        this.#turns.say(runtime);
      });
      runtime.stopping = stopping;
      this.#turns.say(runtime);
      this.#room.wake(); // what waited here for room was given back by now
      return answerWhenHeld ? Promise.race([over, answered]) : over;
    }
    runtime.pending += 1;
    const epoch = runtime.stopEpoch;
    const isNext = fromPerson && this.#turns.isAnswered(runtime); // for its person the turn is over: this one begins the next
    const waits = isNext ? "steer" : fromPerson && prepared!.intent === "chat" ? loadPersonSettings(this.#home, row.userId).midTurn : "follow_up";
    const tracked = Handoff.track(key, command, prepared!, fromPerson, waits);
    runtime.handoff.add(tracked, runState.hasActiveRun(runtime.runs) && !isNext);
    this.broadcastDock(id);
    if (runtime.awaitingRoom) this.#room.wake(); // with a person's message it may go first
    const result = runtime.dispatch
      .then(() => this.#deliver(key, id, command, prepared!, tracked, epoch, client))
      .finally(() => {
        this.#inFlight.delete(key);
        runtime.pending -= 1;
        if (runtime.handoff.release(key)) this.broadcastDock(id);
        if (command.type === "answer") this.#hooks.runningChanged?.(id); // its card needs nobody now, or is open again
        this.#room.wake();
      });
    runtime.dispatch = result.catch(() => undefined);
    if (!answerWhenHeld) return result;
    return runtime.handoff.answer(key, runtime.process === "compacting" || runtime.awaitingRoom || runtime.stopping !== undefined, result, (ack) => {
      if (typeof answerWhenHeld === "function" && ack.t === "ack" && ack.status === "failed") answerWhenHeld(ack);
    });
  }

  /** Whether the command sent under `key` came and was taken, without sending it; `error`: why it was not. */
  received(key: string, id: string, language?: ClientContext["language"]): { readonly received: boolean; readonly error?: string } {
    const previous = this.#store.commandState(key);
    if (previous?.conversation !== id) return { received: false };
    const { status, error } = convInput.previousCommandAck(key, id, previous, this.#inFlight, this.#runtimes.get(id)?.handoff, language);
    return { received: status === "duplicate", ...(error ? { error } : {}) };
  }

  /** Entry ids in Pi's own session (the source the projection follows), for reconciliation checks. */
  async sessionEntryIds(id: string): Promise<string[]> {
    const agent = await this.#ensure(id, false);
    const data = await agent.call({ type: "get_entries" });
    return data.entries.map((entry) => entry.id);
  }

  /**
   * Archiving: stops admitting work, waits for what is queued, and stops the Pi process if no run is in progress.
   * Returns false (and admits work again) when a run is in progress unless `force` is true (used for timed-out routines).
   */
  async retire(id: string, options: { force?: boolean } = {}): Promise<boolean> {
    const runtime = this.#runtimes.get(id);
    if (!runtime) return true;
    runtime.retired = true;
    this.#room.wake(); // what waits for room gives up
    if (!options.force) {
      await runtime.starting?.catch(() => undefined);
      await runtime.dispatch;
      if (runState.hasSettlingRun(runtime.runs)) await runtime.sync;
      if (runState.hasActiveRun(runtime.runs)) {
        runtime.retired = false;
        return false;
      }
      while (runtime.borrowed.size > 0) await Promise.allSettled(runtime.borrowed);
    }
    clearTimeout(runtime.idleTimer);
    this.#liveCoalescer.clear(id);
    await runtime.closing;
    const agent = runtime.agent;
    if (agent?.running) {
      await rt.closeAgent(runtime, agent);
      if (agent.running) agent.kill("SIGKILL");
    }
    const active = runState.takeActiveRunForExit(runtime.runs);
    if (active) this.#store.openTurns.close(id, active.id);
    rt.clearRuntimeForExit(runtime);
    if (active) this.#turnChanged(runtime);
    if (!rt.isWatched(runtime)) this.#runtimes.delete(id);
    this.#room.leave(id);
    return true;
  }

  /**
   * Stops a conversation's Pi child without retiring it, so its next message starts fresh with updated launch
   * settings: now when idle, else once its run settles (false).
   */
  async recycle(id: string): Promise<boolean> {
    const runtime = this.#runtimes.get(id);
    if (!runtime?.agent?.running) {
      // A child being started may have read its launch settings already: it relaunches once it is between turns.
      if (runtime?.starting === undefined) return true;
      runtime.stale = true;
      return false;
    }
    runtime.stale = !rt.isReclaimable(runtime);
    if (runtime.stale) return false;
    clearTimeout(runtime.idleTimer);
    await rt.closeAgent(runtime, runtime.agent);
    return true;
  }

  /** Clears a previous retired marker when a conversation id is reactivated. */
  unretire(id: string): void {
    const runtime = this.#runtimes.get(id);
    if (runtime) runtime.retired = false;
  }

  /** For tests: kill the conversation's process group without any cleanup. */
  kill = (id: string): void => this.#runtimes.get(id)?.agent?.kill("SIGKILL");

  /** Refuses new commands from now on (the first step of a shutdown); an update's hold can be lifted again. */
  beginDrain(on = true): void {
    this.#draining = on;
    if (on) contain("conversation", "setting back the tries of the open turns", () => this.#store.openTurns.forgetTries());
    if (!on) this.resumeOpenTurns(); // of an agent that died meanwhile
    if (on) this.#room.wake(); // what waits for room gives up
    if (on) this.#asks.park(); // a card waiting in its turn lets the turn end now, not at the drain's deadline
  }

  /**
   * Stops taking commands, lets running turns settle (up to `timeoutMs`), copies what Pi stored, then stops the
   * children. Closing a child's stdin alone would abort its run.
   */
  async drainAll(timeoutMs = 120_000): Promise<void> {
    this.beginDrain();
    // One deadline for everything (startup, queued hand-offs, settling, final sync): launchd's ExitTimeOut is fixed.
    const deadline = Date.now() + timeoutMs;
    const left = () => Math.max(0, deadline - Date.now());
    const within = <T>(promise: Promise<T> | undefined) =>
      Promise.race([
        promise?.catch(() => undefined),
        new Promise<undefined>((resolve) => void (setTimeout(resolve, left()) as { unref?: () => void }).unref?.()),
      ]);
    await Promise.all(
      [...this.#runtimes.values()].map(async (runtime) => {
        await within(runtime.starting);
        await within(runtime.dispatch);
        const agent = runtime.agent;
        if (!agent?.running) return;
        // Listen before asking: the settle may arrive in the same chunk as the state reply.
        const settleAbort = new AbortController();
        const settled = agent.settled(Math.max(1, left()), settleAbort.signal).catch(() => undefined);
        const state = await within(agent.getState());
        if (state?.isStreaming || state?.isCompacting) await within(settled);
        else settleAbort.abort();
        await within(runtime.sync);
        await agent.stop();
      }),
    );
    await this.#fileScanner.close(Math.min(2_000, Math.max(200, left())));
    this.#liveCoalescer.clearAll();
    this.#asks.close();
  }

  async #deliver(
    key: string,
    id: string,
    command: MessageCommand,
    prepared: PreparedCommand,
    tracked: TrackedQueuedItem,
    stopEpoch: number,
    client: ClientContext | undefined,
  ): Promise<ServerMessage> {
    const runtime = this.#runtime(id);
    const releaseClaim = (silent = false) =>
      command.type === "answer" ? this.#store.attention.releaseAnswerClaim(command.request, key, silent ? { silentChanged: true } : undefined) : false;
    const fail = (state: "cancelled" | "failed" | "unknown", reason: string, disp?: "started" | "queued") => {
      if (isGivenBack(this.#store, key)) return failedAck(key, reason);
      // Its sender was told "accepted", so it left their composer: it shows as unsent.
      const unsent = runtime.handoff.answered(key) && convInput.interruptedFallbackText(prepared) !== "";
      this.#store.setCommandState(key, unsent ? "interrupted" : state, reason, disp);
      if (unsent) this.#sendSnapshot(id);
      return failedAck(key, reason);
    };
    const failCancelled = (disp?: "started" | "queued") => {
      releaseClaim(runtime.handoff.item(key) !== undefined);
      this.#store.setCommandRunId(key, null);
      return fail("cancelled", pick(REFUSALS.stopped, client?.language), disp);
    };
    const failNotRunning = () => fail("cancelled", "not_running");
    // The agent takes no more from its queue in a turn it is stopping: what is sent meanwhile waits here, then starts the next.
    while (runtime.stopping !== undefined) await runtime.stopping;
    // Stop was pressed after this was queued and before its turn: it is not handed over.
    if (stopEpoch !== runtime.stopEpoch) return failCancelled();
    if (prepared.onlyIfRunning && !runState.hasActiveRun(runtime.runs)) return failNotRunning();
    const row = this.#store.conversation(id);
    const asked = { language: client?.language, what: command.type, user: row?.userId ?? "", conversation: id };
    const gaveUp = () => {
      if (stopEpoch !== runtime.stopEpoch) return REFUSALS.stopped;
      if (prepared.onlyIfOpen && this.#store.tasks.finishedByPerson(id)) return REFUSALS.finished;
      return this.#closedTo(runtime);
    };
    let agent: AgentProcess;
    try {
      // One that would start a session's run: also when its process is there and nothing is waited for.
      const why = row?.kind === "session" && !runState.hasActiveRun(runtime.runs) ? gaveUp() : undefined;
      if (why) throw refusalError(why);
      agent = await this.#ensure(id, true, gaveUp);
    } catch (error) {
      if (stopEpoch !== runtime.stopEpoch) return failCancelled();
      // Pi never got it: nothing ran.
      releaseClaim();
      return fail("failed", answerError(error, asked).message);
    }
    let promptRunId: string | undefined;
    const cancelPromptRun = () => {
      const owned = promptRunId ?? runtime.inFlight?.runId;
      if (owned && runState.cancelStartingRun(runtime.runs, { id: owned })) this.#turnChanged(runtime);
      promptRunId = undefined;
    };
    try {
      const { isStreaming: busy, restsOn } = await agent.getState();
      if (prepared.onlyIfRunning && !busy && !runState.hasActiveRun(runtime.runs)) return failNotRunning();
      const goesOnSince = goesOnFrom(this.#store.attention, restsOn, command);
      if (!runState.hasActiveRun(runtime.runs)) {
        const opened = runState.beginStartingRun(runtime.runs, "prompt", this.#store.lastSeq(id), undefined, goesOnSince);
        if (opened) {
          if (goesOnSince !== undefined) opened.goesOnFrom = restsOn;
          promptRunId = opened.id;
          this.#store.setCommandRunId(key, opened.id);
          this.#turnChanged(runtime);
        }
      }
      this.#touch(id);
      let disposition: Accepted | undefined;
      // The agent decides when it takes it: idle, it starts a run; busy, it is steered into the run or queued after it.
      // Stop may have come in while this was starting Pi or asking its state: checked again right before the hand-off.
      if (stopEpoch !== runtime.stopEpoch) {
        cancelPromptRun();
        return failCancelled();
      }
      if (client) runtime.lastClient = client;
      const images = loadPiImagesForFiles(this.#home, prepared.files ?? []);
      const sentDuringRunId = promptRunId ? undefined : runState.activeRunOf(runtime.runs)?.id;
      const inFlight: rt.InFlight = { item: tracked, runId: promptRunId, sentDuringRunId, taken: false };
      runtime.inFlight = inFlight;
      try {
        const queue = { id: tracked.id, mode: agentMode(tracked.mode), now: isOwnWords(tracked), shown: tracked };
        const answers = answeredCall(this.#store.attention, command);
        const body = { type: "prompt", message: tracked.rawMessage, ...(images.length > 0 ? { images } : {}), queue, answers } as const;
        disposition = await agent.prompt(body, () => runtime.stopEpoch === stopEpoch, this.#options.compactionWaitMs);
      } finally {
        promptRunId ??= inFlight.runId;
        inFlight.taken = true;
      }
      if (disposition === "started" || disposition === "resumed") {
        rt.resolveStartedPromptRun(runtime, this.#store, id, key, promptRunId, disposition === "resumed", () => this.#turnChanged(runtime));
        // The card is answered now: if the agent dies before it says that it began, the next one goes on with the answer.
        if (disposition === "resumed") turnBegan(runtime, this.#store);
        // Effective moment #1: Pi accepted this starting input -> apply input-vs-attention rules once.
        if (markAttentionKeyApplied(runtime.appliedAttentionKeys, key)) {
          applyInputToAttention(this.#store.attention, {
            conversationId: id,
            commandKey: key,
            origin: prepared.origin,
            intent: prepared.intent,
            ...(command.type === "answer" ? { request: command.request } : {}),
          });
        }
      } else {
        cancelPromptRun();
        const currentId = disposition === "queued" ? (sentDuringRunId ?? runState.activeRunOf(runtime.runs)?.id) : undefined;
        this.#store.setCommandRunId(key, currentId ?? null);
      }
      if (disposition === undefined) {
        return failCancelled();
      }
      // A Stop arrived while this prompt was in flight and the agent queued it: it is dropped, unless the model has it already.
      if (disposition === "queued" && runtime.stopEpoch !== stopEpoch) {
        const cleared = await clearAgentQueue(runtime, agent, undefined).catch(() => []);
        // This one's sender hears that it was not sent and still has it.
        const others = cleared.filter((item) => item.commandKey !== key);
        if (dropQueued(runtime, this.#store, id, others).length > 0) this.#showUnsentLeft(id);
        if (!runtime.handoff.isRead(key) && !this.#store.isStored(id, key)) return failCancelled(disposition);
      }
      // The person wrote while a card waits in the turn: it gives way now, or the message would wait behind it.
      const writesPast = disposition === "queued" && this.#asks.waiting(id) && personWrites(prepared);
      if (writesPast && markAttentionKeyApplied(runtime.appliedAttentionKeys, key))
        applyInputToAttention(this.#store.attention, { conversationId: id, commandKey: key, origin: "owner", intent: prepared.intent, joinsTurn: true });
      // No message of its own is stored for an answer its turn went on with: "handled", as when the turn waited for it.
      this.#store.setCommandState(key, "sent", undefined, disposition === "resumed" ? "handled" : disposition);
      // A message the owner (or the first-message sender) handed over replaces a first message left unsent.
      if (this.#store.clearFirstMessage(id)) this.listChanged();
      const reported = convInput.ackDispositionOf(disposition, tracked.mode);
      return { t: "ack", key, status: "accepted", ...(reported ? { disposition: reported } : {}) };
    } catch (error) {
      cancelPromptRun();
      this.#store.setCommandRunId(key, null);
      const hasHandoff = runtime.handoff.item(key) !== undefined;
      const released = releaseClaim(hasHandoff);
      if (!released && !hasHandoff && !runState.hasStreamingRun(runtime.runs) && this.#store.attention.hasOpen(id)) this.broadcastDock(id);
      // It answered with an error: refused. It died or did not answer: we cannot tell whether it ran.
      const refused = agent.running && !(error instanceof NoAnswer);
      const detail = answerError(error, asked).message;
      return refused ? fail("failed", detail) : fail("unknown", pick(REFUSALS.lostAgent(detail), client?.language));
    } finally {
      // A Stop meanwhile leaves this message to its sender (`dropQueued`).
      if (runtime.inFlight?.item.commandKey === key) runtime.inFlight = undefined;
    }
  }

  /** Restarts the idle countdown of a conversation: not for every token of an answer, nor does each of them ask the store. */
  #touch(id: string): void {
    const runtime = this.#runtime(id);
    const now = Date.now();
    const { idleMs = 30 * 60_000, longTermIdleMs = this.#options.idleMs ?? 65 * 60_000 } = this.#options;
    if (runtime.idleTimer && now - runtime.lastActive < Math.min(30_000, idleMs / 4, longTermIdleMs / 4)) return;
    const kind = this.#store.conversation(id)?.kind;
    runtime.lastActive = now;
    clearTimeout(runtime.idleTimer);
    runtime.idleTimer = setTimeout(() => void this.#reclaim(id), kind === "main" || kind === "assistant" ? longTermIdleMs : idleMs);
    runtime.idleTimer.unref();
  }

  /** Stops an idle conversation's Pi process (its session file stays; the next message resumes it). */
  async #reclaim(id: string): Promise<boolean> {
    const runtime = this.#runtimes.get(id);
    if (!runtime) return false;
    const agent = runtime.agent;
    if (!agent || !rt.isReclaimable(runtime) || this.#draining) return false;
    await rt.closeAgent(runtime, agent);
    return true;
  }

  #runtime(id: string): Runtime {
    let runtime = this.#runtimes.get(id);
    if (!runtime) {
      runtime = rt.createRuntime(id, this.#store.conversation(id)?.status === "archived");
      this.#runtimes.set(id, runtime);
    }
    return runtime;
  }

  #sayState(runtime: Runtime): void {
    const state = rt.buildConversationState(runtime, this.#store);
    this.#broadcast(runtime.id, (epoch, seq) => ({ t: "state", conversation: runtime.id, epoch, seq, state }));
    this.#turns.say(runtime);
    this.#turns.sayState(runtime, state);
  }

  /** A turn is going now, or none is: the lists hear it, and who has the conversation open. */
  #turnChanged(runtime: Runtime): void {
    this.#hooks.runningChanged?.(runtime.id);
    this.#sayState(runtime);
  }

  #broadcast(id: string, build: (epoch: number, seq: number) => ServerMessage): void {
    this.#liveCoalescer.flush(id);
    this.#emitBroadcast(id, build);
  }
  #emitBroadcast(id: string, build: (epoch: number, seq: number) => ServerMessage): void {
    const runtime = this.#runtimes.get(id);
    if (!runtime) return;
    runtime.seq += 1;
    if (runtime.listeners.size === 0) return;
    const message = build(runtime.epoch, runtime.seq);
    for (const listener of [...runtime.listeners]) listener(message);
  }

  #buildDock(id: string): Dock {
    return rt.buildConversationDock(this.#runtimes.get(id), this.#store, id, this.#hooks.dockNotices?.(id) ?? [], this.#asks.waiting(id));
  }

  /** Broadcasts the unified dock snapshot (`gooko_dock`) to subscribed clients. */
  broadcastDock(id: string): void {
    const runtime = this.#runtimes.get(id);
    if (!runtime) return;
    const dock = this.#buildDock(id);
    runtime.sentNext = dock.next?.callId;
    this.#turns.sayDock(runtime, dock);
    this.#broadcast(id, (epoch, seq) => ({ t: "live", conversation: id, epoch, seq, event: { type: "gooko_dock", dock } }));
  }

  /** Why a conversation takes nothing new: what waits for room gives up. */
  #closedTo(runtime: Runtime): LocalText | undefined {
    if (this.#draining) return REFUSALS.restarting;
    if (runtime.retired) return REFUSALS.archiving;
    const userId = this.#store.conversation(runtime.id)?.userId ?? "";
    return this.#store.accounts.user(userId)?.status === "disabled" ? REFUSALS.disabled : undefined;
  }

  /** Its process, started once there is room for it, unless `gaveUp` says why it is not wanted any more. */
  #ensure(id: string, refresh = true, gaveUp = () => this.#closedTo(this.#runtime(id))): Promise<AgentProcess> {
    const runtime = this.#runtime(id);
    if (refresh && rt.isOutdated(runtime)) return rt.stopOutdated(runtime).then((stopped) => this.#ensure(id, stopped, gaveUp));
    if (runState.isProcessReady(runtime.process) && runtime.agent?.running) return Promise.resolve(runtime.agent);
    if (this.#draining) {
      if (!runtime.starting) this.#room.leave(id); // let in just now
      return Promise.reject(restartingError());
    }
    // The old process is still stopping: never two children for one conversation.
    if (runtime.closing !== undefined) return runtime.closing.then(() => this.#ensure(id, true, gaveUp));
    // Subagents need no room (docs/architecture.md).
    if (!runtime.starting && !this.#room.holds(id) && !isSubagent(this.#store, id)) {
      return this.#room.take(runtime, gaveUp).then((why) => {
        if (why) throw refusalError(why);
        return this.#ensure(id, refresh, gaveUp);
      });
    }
    runtime.starting ??= this.#start(id).finally(() => {
      runtime.starting = undefined;
    });
    return runtime.starting;
  }

  /** Goes on with the turns nobody is at work on: the last server left them, or their agent died during a drain. */
  resumeOpenTurns(): void {
    for (const open of this.#store.openTurns.all()) {
      const { conversationId: id, runId, ...turn } = open;
      if (this.isRunning(id)) continue;
      const run: runState.Run = { id: runId, phase: "starting", kind: "internal", ...turn };
      const fate = fateOf(this.#store, open, run);
      if (fate === "resume") this.#resume(id, run);
      else if (fate === "forget") this.#store.openTurns.close(id, runId);
      else this.#runLost(id, run, waitsForAnswer(this.#store, id, run.startedAt));
    }
  }

  /** In the conversation's queue: what is sent meanwhile reaches the turn once it goes on. */
  #resume(id: string, run: runState.Run): void {
    const runtime = this.#runtime(id);
    runState.holdForNextAgent(runtime.runs, run);
    this.#turnChanged(runtime);
    runtime.pending += 1;
    runtime.dispatch = runtime.dispatch
      .then(() =>
        resumeTurn({
          ...{ runtime, run, store: this.#store, draining: () => this.#draining },
          agent: () => this.#ensure(id, true, () => (run.abortedBy ? REFUSALS.stopped : this.#closedTo(runtime))),
          over: (finished, waiting) => {
            runState.takeActiveRunForExit(runtime.runs);
            containIn(id, "giving back what waited", () => dropQueued(runtime, this.#store, id, waiting).length > 0 && this.#sendSnapshot(id));
            containIn(id, "releasing what it was told", () => this.#hooks.backgroundRelease?.(id, "exit"));
            this.#room.wake();
            this.#hooks.runningChanged?.(id);
            containIn(id, "telling of the end of a turn", () => this.#runLost(id, run, finished));
            this.broadcastDock(id);
            this.#sayState(runtime);
            this.listChanged();
          },
        }),
      )
      .catch((error) => log.error("conversation", "resuming a turn that was cut off failed", { conversation: id, error }))
      .then(() => {
        if (runState.resumingRunOf(runtime.runs) !== run) return; // else a drain came first: it waits on disk
        runState.takeActiveRunForExit(runtime.runs);
        this.#turnChanged(runtime);
      })
      .finally(() => (runtime.pending -= 1));
  }

  /** A run whose agent died is over. A child ended by Stop (it did not answer the abort) counts as stopped, not as a crash. */
  #runLost(id: string, run: runState.Run, finished = false): void {
    containIn(id, "storing the end of a turn", () => this.#store.openTurns.close(id, run.id));
    const row = this.#store.conversation(id);
    if (!row) return;
    const { actors, decisionAnswerContinuation } = runState.runActorsFromCommands(this.#store.commandsForRun(run.id));
    const { fromSeq, abortedBy } = run;
    if (actors.length > 0) this.#runtime(id).lastTurnActor = actors[actors.length - 1];
    if (row.kind !== "run" && abortedBy?.kind !== "owner") containIn(id, "marking it unread", () => this.#store.setUnread(id, true));
    this.#hooks.settled?.(row, { fromSeq, aborted: Boolean(abortedBy), exited: !finished, actors, abortedBy, decisionAnswerContinuation });
  }

  async #start(id: string): Promise<AgentProcess> {
    const row = this.#store.conversation(id);
    if (!row) {
      this.#room.leave(id);
      throw refusalError(REFUSALS.noConversation(id), "not_found");
    }
    const runtime = this.#runtime(id);
    const prevProcess = runtime.process;
    let sessionDir: string;
    let launch: Launch;
    let appendFile: string;
    try {
      if (runtime.retired || this.#draining) throw this.#draining ? restartingError() : refusalError(REFUSALS.archiving, "conflict");
      runtime.process = "starting";
      runtime.stale = false;
      if (!runState.resumingRunOf(runtime.runs)) runState.takeActiveRunForExit(runtime.runs);
      runtime.retry = undefined;
      runtime.compactionReason = undefined;
      runtime.draft = rt.emptyDraft();
      runtime.pendingToolDurations.clear();
      runtime.recentToolResults.clear();
      this.#liveCoalescer.clear(id);
      // A new epoch starts before the process does: watching clients get a snapshot now, then every event of the new process in order under that epoch.
      runtime.epoch += 1;
      this.#sendSnapshot(id);
      sessionDir = conversationSessionDir(this.#home, id);
      launch = await conversationLaunch(this.#home, row, this.#hooks.launch);
      if (runtime.retired || this.#draining) throw this.#draining ? restartingError() : refusalError(REFUSALS.archiving, "conflict");
      appendFile = join(sessionDir, "append-system-prompt.md");
      writeFileSync(appendFile, launch.appendSystemPrompt);
    } catch (error) {
      this.#room.leave(id);
      runtime.process = runtime.agent?.running ? prevProcess : "none";
      throw error;
    }
    const current = () => runtime.agent === agent;
    const agent: AgentProcess = new AgentProcess({
      agent: {
        ...launch.agent,
        sessionDir,
        appendSystemPrompt: appendFile,
        ...(row.sessionFile
          ? { sessionFile: row.sessionFile, goesOn: runState.resumingRunOf(runtime.runs) !== undefined }
          : { model: row.model ?? this.#options.model, ...(row.thinking ? { thinking: row.thinking as ThinkingLevel } : {}) }),
      },
      cwd: row.cwd,
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        ...userEnv(),
        LANG: "en_US.UTF-8",
        // The project's variables (and its PATH) first; Gooko's Pi home, proxy and identity always win.
        ...launch.env,
        ...piEnv(personHome(this.#home, row.userId)),
        ...conversationMark(this.#home, id),
        GOOKO_KIND: row.kind,
        // Where its bash tool runs commands so that one can go on in the background; a run has no later turn to hear of it.
        ...(row.kind === "run" ? {} : { GOOKO_JOBS_DIR: jobsDir(this.#home, row.userId, id) }),
        ...this.#options.env,
      },
      ...(this.#options.prepare ? { prepare: this.#options.prepare } : {}),
      onHostCall: async (method, payload, signal) => {
        if (!current() || !this.#hooks.dialog) return undefined;
        try {
          return (await this.#hooks.dialog(this.#store.conversation(id) ?? row, method, payload, signal)) ?? null;
        } catch (error) {
          return { error: error instanceof Error ? error.message : String(error) };
        }
      },
      onExit: () => {
        if (!current()) return;
        this.#asks.drop(id); // its card stays open, parked
        const cutOff = !runtime.closing && runtime.process !== "closing" && !this.#draining;
        // One that was to go on with a turn: whoever started it tries again (`#resume`).
        const resuming = runState.resumingRunOf(runtime.runs);
        const run = resuming ? undefined : runState.takeActiveRunForExit(runtime.runs);
        // Died during a run it had begun (not stopped by Gooko): the next one goes on with it.
        const goesOn = run?.phase === "streaming" && cutOff && mayResume(this.#store, id, run);
        this.#room.leave(id);
        const isOver = !goesOn && !resuming;
        const hadQueue = runtime.queuedItems.length > 0 && isOver;
        // No turn is left for what waited: its person has it back now, not once the next agent finds it in its store.
        containIn(id, "giving back what waited", () => {
          if (hadQueue && cutOff && dropQueued(runtime, this.#store, id, runtime.queuedItems).length > 0) this.#showUnsentLeft(id);
        });
        let dockDue = rt.clearRuntimeForExit(runtime, !isOver) || hadQueue;
        if (rt.releaseClaims(runtime, this.#store, this.#inFlight) > 0) dockDue = true;
        // What the turn has to tell is told in it.
        if (isOver) containIn(id, "releasing what it was told", () => this.#hooks.backgroundRelease?.(id, "exit"));
        if (goesOn) this.#resume(id, run);
        else if (isOver) {
          this.#hooks.runningChanged?.(id);
          containIn(id, "telling of the end of a turn", () => {
            if (run && cutOff) this.#runLost(id, run, waitsForAnswer(this.#store, id, run.startedAt));
            else if (run && !this.#draining) this.#store.openTurns.close(id, run.id); // a drain leaves it to the next server
          });
        }
        // Clients keep the dock across a state frame: broadcast cleared queue and revealed attention items before idle state.
        if (dockDue || this.#store.attention.hasOpen(id)) this.broadcastDock(id);
        this.#sayState(runtime);
        if (row.kind !== "run") this.listChanged();
      },
      // What Gooko's extensions report on their own (a compaction or summary that failed) goes to the server log.
      onLog: (line) => current() && log.warn("agent", line, { conversation: id }),
    });
    let startCompacting: boolean | undefined;
    const deduped = dedupeExtensionErrors((event) => current() && this.#onEvent(id, event));
    agent.onEvent((event) => {
      // Its last lines can be read after its exit: a turn does not begin with a dead agent.
      if (!current() || (event.type === "agent_start" && !agent.running)) return;
      if (runtime.process === "starting") {
        if (event.type === "compaction_start") startCompacting = true;
        else if (event.type === "compaction_end") startCompacting = false;
      }
      if (
        event.type === "extension_error" &&
        (event.event === "send_message" || (event.event === "command" && runState.startingRunOf(runtime.runs)?.kind === "background"))
      ) {
        // Cancel the failed background `starting` run immediately so a concurrent prompt cannot merge into it,
        // then sync prefix entries before releasing the pump claim.
        this.cancelBackgroundRunIfStarting(id);
        void this.#queueSync(id).finally(() => this.#hooks.backgroundRelease?.(id, "send_message_error"));
      }
      deduped(event);
    });
    const previous = runtime.agent;
    runtime.agent = agent;
    runtime.signIns = this.#signIns;
    try {
      const state = await agent.start();
      runtime.model = state.model ? `${state.model.provider}/${state.model.id}` : undefined;
      runtime.thinkingLevel = state.thinkingLevel;
      if (state.isStreaming) {
        runState.onRunAgentStart(runtime.runs, this.#store.lastSeq(id));
        this.#hooks.runningChanged?.(id);
      }
      // A model chosen while the conversation was not running (or for a resumed session file).
      if (!state.isStreaming) await this.#applyModel(id, agent).catch((error) => log.warn("conversation", "model not set", { conversation: id, error }));
      if (state.sessionFile && state.sessionFile !== row.sessionFile) this.#store.setSessionFile(id, state.sessionFile);
      // Anything Pi stored that the projection has not seen (a crash between the two) is copied in first.
      await this.#queueSync(id);
      if (state.waiting.length + runtime.queuedItems.length > 0) {
        await adoptWaiting(runtime, this.#store, agent, state.waiting);
        this.broadcastDock(id);
      }
      if (interruptUndelivered(this.#store, id, this.#inFlight, runtime.queuedItems)) this.#sendSnapshot(id);
      if (!agent.running || !current()) throw refusalError(REFUSALS.startExited(id));
      runtime.process = (startCompacting ?? Boolean(state.isCompacting)) ? "compacting" : "ready";
      this.#touch(id);
      this.#sayState(runtime);
      return agent;
    } catch (error) {
      this.#room.leave(id);
      if (current()) {
        runtime.agent = previous?.running ? previous : undefined;
        runtime.process = previous?.running ? prevProcess : "none";
        if (!previous?.running && !runState.resumingRunOf(runtime.runs) && runState.takeActiveRunForExit(runtime.runs)) this.#hooks.runningChanged?.(id);
      }
      agent.kill("SIGKILL");
      this.#sayState(runtime);
      throw error;
    }
  }

  #onEvent(id: string, event: AgentEvent): void {
    const runtime = this.#runtime(id);
    this.#touch(id);
    if (this.#turns.hear(runtime, event)) return;
    if (event.type === "extension_error") {
      runtime.sync = runtime.sync
        .then(() => {
          const [row] = this.#store.appendEntries(id, [extensionErrorEntry(event)]);
          if (!row) return;
          const [projected] = this.#project(id, [row], (entries) => entries.map(fitProjectedEntry));
          if (!projected) return;
          this.#broadcast(id, (epoch, seq) => ({ t: "entry", conversation: id, epoch, seq, entry: projected }));
          this.#turns.say(runtime, [projected]);
        })
        .catch((error) => log.error("conversation", "showing an extension's error failed", { conversation: id, error }));
      return;
    }
    if (event.type === "tool_execution_end" && !isNestedToolEvent(event)) {
      rt.recordToolDuration(runtime, this.#store, id, event.toolCallId, event.durationMs);
    }
    const retry = reduceRetryStatus(runtime.retry, event);
    if (retry !== runtime.retry) {
      runtime.retry = retry;
      if (event.type !== "agent_settled") this.#sayState(runtime);
    }
    let synced = false;
    if (event.type === "agent_start") {
      turnBegan(runtime, this.#store, event.after);
      runtime.organizeFailed = undefined;
      this.#hooks.runningChanged?.(id);
      const conv = this.#store.conversation(id);
      if (this.#store.attention.hasOpen(id) || runtime.sentNext) this.broadcastDock(id);
      this.#sayState(runtime);
      if (conv?.kind !== "run") this.listChanged();
    } else if (event.type === "agent_settled") {
      // Stored first: a run whose end cannot be is still its agent's, and goes on or is lost with it (I18).
      const ending = runState.activeRunOf(runtime.runs);
      if (ending) this.#store.openTurns.close(id, ending.id);
      // Transition active run `streaming/starting -> settling` BEFORE clearing attention/dock so isBusy() stays true
      // across the cards' cancel, #queueSync, and hooks.settled, and Run N is frozen against any Run N+1 commands.
      const settledRun = runState.onRunAgentSettled(runtime.runs, runtime.handoff.startedKeys());
      containIn(id, "taking up what was sent meanwhile", () => {
        if (settledRun && rt.promoteInFlightOnSettle(runtime, this.#store, id, settledRun.id)) this.#hooks.runningChanged?.(id);
      });
      this.#room.wake();
      containIn(id, "ending a turn", () => {
        // Stop cancels any question/update created during the aborted turn before status/dock updates.
        if (event.aborted) this.#store.attention.resolveConversation(id, "cancelled", "stop", (r) => r.kind === "question" || r.kind === "update");
      });
      synced = true;
      if (!settledRun) void this.#queueSync(id).then(() => this.#sayState(runtime));
      else {
        const conv = this.#store.conversation(id);
        const abortedBy = settledRun.abortedBy;
        // Sync stored entries BEFORE broadcasting streaming=false so clients receive the persisted assistant
        // message before clearing their streamed draft (preventing a brief blank-tail / user-bubble flash).
        const fromSeqReady = settledRun.fromSeqReady ?? Promise.resolve(settledRun.fromSeq);
        const releaseSettledRun = () => {
          containIn(id, "releasing what it was told", () => this.#hooks.backgroundRelease?.(id, "settled"));
          runState.finishSettlingRun(runtime.runs, settledRun.id);
        };
        let isReported = false;
        void this.#queueSync(id)
          .then(async () => {
            const settledCommands = this.#store.commandsForRun(settledRun.id);
            const { actors, decisionAnswerContinuation } = runState.runActorsFromCommands(settledCommands);
            const clearHandoffKeys = [...new Set([...(settledRun.startedHandoffKeys ?? []), ...settledCommands.map((c) => c.key)])];
            if (actors.length > 0) runtime.lastTurnActor = actors[actors.length - 1];
            if (conv && conv.kind !== "run" && abortedBy?.kind !== "owner") containIn(id, "marking it unread", () => this.#store.setUnread(id, true));
            const activeRun = runState.activeRunOf(runtime.runs);
            const releasedClaims = rt.releaseClaims(runtime, this.#store, this.#inFlight, activeRun ? this.#store.commandsForRun(activeRun.id) : []);
            const streamingNow = runState.hasStreamingRun(runtime.runs);
            if (!streamingNow) runtime.draft = rt.emptyDraft();
            settledRun.synced = true;
            const handoffCleared = clearHandoffKeys.length > 0 && runtime.handoff.clearStarted(clearHandoffKeys);
            const dockDue = handoffCleared || releasedClaims > 0 || (!streamingNow && this.#store.attention.hasOpen(id));
            if (dockDue || rt.dockNextChanged(runtime, this.#store)) this.broadcastDock(id);
            this.#sayState(runtime);
            this.#fileScanner.rescanPending(id);
            const fromSeq = await fromSeqReady;
            releaseSettledRun();
            const row = this.#store.conversation(id);
            if (row) {
              isReported = true;
              containIn(id, "what follows a turn", () =>
                this.#hooks.settled?.(row, { fromSeq, aborted: event.aborted, actors, abortedBy, decisionAnswerContinuation }),
              );
            }
            this.#hooks.runningChanged?.(id);
            if (row && row.kind !== "run") this.listChanged();
            if (runtime.stale) await this.recycle(id);
          })
          .catch((error) => {
            releaseSettledRun();
            // Whoever waits for it hears that it is over: nothing of it is left that could say so later.
            if (!isReported) containIn(id, "telling of the end of a turn", () => this.#runLost(id, settledRun));
            this.#turnChanged(runtime);
            log.error("conversation", "ending its turn failed", { conversation: id, error });
          });
      }
    }
    if (event.type === "compaction_start") {
      if (runState.isProcessReady(runtime.process)) runtime.process = "compacting";
      runtime.handoff.holdAll();
      runtime.compactionReason = event.reason;
      runtime.organizeFailed = undefined;
      this.#sayState(runtime);
    } else if (event.type === "compaction_end") {
      if (runtime.process === "compacting") runtime.process = "ready";
      runtime.compactionReason = undefined;
      if (!event.aborted && event.errorMessage) runtime.organizeFailed = { at: Date.now(), message: event.errorMessage };
      this.#room.wake();
      synced = true;
      // Sync the persisted compaction entry before clearing compacting=false so clients never flash blank.
      void this.#queueSync(id).then(() => this.#sayState(runtime));
    }
    if (event.type === "queue_update") {
      rt.adoptQueueUpdate(runtime, this.#store, event, () => this.#turnChanged(runtime));
      this.broadcastDock(id);
      return;
    }
    const next = reduceLiveDraft(runtime.draft, event);
    if (event.type === "tool_execution_update" && !roomWaitChanged(runtime.draft, next, event.toolCallId)) {
      if (!toolTailDue(runtime, next)) {
        if (next !== runtime.draft) holdToolTail(runtime, event, (held) => containIn(id, "showing a tool's output", () => this.#onEvent(id, held)));
        return;
      }
      runtime.heldTail = undefined;
    }
    runtime.draft = next;
    if (LIVE.has(event.type)) {
      const projected = projectLiveEvent(event);
      if (projected) this.#liveCoalescer.push(id, projected);
    }
    if (!synced && STORED.has(event.type)) void this.#queueSync(id);
  }

  /** Copies new session entries into the projection (in order, once each) and broadcasts them. Returns added entry ids. */
  #queueSync(id: string): Promise<Set<string> | null> {
    const runtime = this.#runtime(id);
    const agent = runtime.agent;
    let reached: SyncedTo | undefined;
    const job = runtime.sync
      .then(async () => {
        if (!agent?.running || runtime.agent !== agent) return null;
        const { entries, ...to } = await agent.call({ type: "get_entries", since: this.#store.lastPiEntryId(id) });
        if (runtime.agent !== agent) return null;
        const { fresh, inlineFiles } = rt.externalizeFreshEntries(this.#home, this.#store, id, entries);
        const added = this.#store.appendEntries(id, fresh, inlineFiles, runtime.pendingToolDurations);
        runtime.turnFeed.untold = added[0]?.seq;
        reached = to;
        rt.trackPersistedToolResults(runtime, added);
        // Effective moment #2: queued inputs that bypassed idle handoff take effect once when their entry lands.
        applyPersistedEntriesToAttention(this.#store.attention, id, added, runtime.appliedAttentionKeys, (keys) => this.#store.commandMetaBatch(keys));
        // Stored now, so broadcast whatever happens next (a new Pi syncs from after these and would never send them).
        await this.#fileScanner.prescan(id, added);
        const projected = this.#project(id, added, (entries) => entries.map(fitProjectedEntry));
        for (let i = 0; i < projected.length; i += 1) {
          const entry = projected[i]!;
          const rawRole = (added[i]?.entry as { message?: { role?: string } } | undefined)?.message?.role;
          // A Pi started meanwhile (or Run N+1 already streaming while Run N settles) has a draft of its own.
          if (rawRole === "assistant" && runtime.agent === agent && !(runState.hasSettlingRun(runtime.runs) && runState.hasStreamingRun(runtime.runs))) {
            runtime.draft = { parts: runningParts(runtime.draft.parts) };
          }
          this.#broadcast(id, (epoch, seq) => ({ t: "entry", conversation: id, epoch, seq, entry }));
        }
        this.#turns.stored(runtime, projected, runtime.agent === agent ? to : undefined);
        // The turn that is going on counts from the message that began it.
        if (projected.some(opensTurn)) this.#sayState(runtime);
        if (runtime.agent === agent && runtime.handoff.landed(added.flatMap(({ commandKey }) => commandKey ?? []))) this.broadcastDock(id);
        const conversation = added.length && this.#hooks.stored ? this.#store.conversation(id) : undefined;
        if (conversation)
          this.#hooks.stored!(
            conversation,
            added.map((row) => row.entry),
          );
        return new Set(added.map((row) => row.entryId));
      })
      .catch((error) => {
        log.error("conversation", "storing its entries failed", { conversation: id, error });
        if (this.#turns.failed(runtime, runtime.agent === agent, reached)) this.#sendSnapshot(id);
        return null;
      });
    runtime.sync = job.then(() => undefined);
    return job;
  }
}
