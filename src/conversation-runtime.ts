// One conversation's state in the host (src/conversations.ts): its Pi child, two-axis lifecycle (`ProcessPhase` + `Run[]`),
// live projection, queue, and handoff bookkeeping.
import type { AgentEvent, AgentState, QueueUpdate } from "./agent/channel.ts";
import type { AgentProcess } from "./agent/process.ts";
import { REFUSALS, refusalError } from "./command-refusals.ts";
import { containIn } from "./contain.ts";
import type { CommandActor } from "./conversation-fit.ts";
import { Handoff } from "./conversation-handoff.ts";
import type { ListedExtras } from "./conversation-hooks.ts";
import type { TrackedQueuedItem } from "./conversation-queue.ts";
import { arrangeAs, fitPendingNotes, type QueueMutation, toPublicQueue } from "./conversation-queue.ts";
import {
  activeRunOf,
  awaitsItsMessage,
  beginStartingRun,
  cancelStartingRun,
  hasActiveRun,
  hasSettlingRun,
  hasStartingRun,
  hasStreamingRun,
  isProcessTransientBusy,
  type ProcessPhase,
  type Run,
  resumingRunOf,
  startingRunOf,
  storingRunOf,
} from "./conversation-runs.ts";
import { DOCK_NEXT_REACH, dockNextOf } from "./dock-next.ts";
import { fitProjectedAround } from "./entry-projection-fit.ts";
import { externalizeEntryImages } from "./files/ingest.ts";
import type { GookoHome } from "./home.ts";
import type {
  ClientContext,
  CompactionReason,
  ConversationInfo,
  ConversationState,
  Dock,
  DockNext,
  DockNotice,
  FileObject,
  HistoryAroundResponse,
  LiveDraft,
  ProjectedEntry,
  QueuedMessage,
  RetryStatus,
  ServerMessage,
} from "./protocol.ts";
import type { LiveTurn } from "./shared/live-turn.ts";
import { rowMark } from "./shared/task-view.ts";
import type { ThinkingLevel } from "./shared/thinking.ts";
import { TURN_REACH_MAX } from "./shared/turn-start.ts";
import type { ConversationRow, EntryRow, Store } from "./store.ts";

export type Listener = (message: ServerMessage) => void;

/** A message on its way to the agent (`Runtime.inFlight`). */
export interface InFlight {
  readonly item: TrackedQueuedItem;
  /** The `starting` run it owns, when no turn is running (any more). */
  runId?: string | undefined;
  /** The run that was going when it was sent. */
  readonly sentDuringRunId?: string | undefined;
  /** The agent has it, waiting or begun with. */
  taken: boolean;
  /** The agent's queue said which run it is for, maybe one after that it was sent in: its answer comes later and changes nothing. */
  isOfRun?: true;
}

/** What the apps that ask for the turn as one value are told (src/turn-live.ts). */
export interface TurnFeed {
  /** Numbered apart from `Runtime.seq`, by the same epoch. */
  seq: number;
  readonly listeners: Set<(message: ServerMessage) => void>;
  /** The turn as it was told last. */
  turn?: LiveTurn;
  /** The state as it was told last. */
  state?: string;
  /** The first entry that is stored and not told yet: no snapshot has it, as what is said of the turn goes with it. */
  untold?: number;
}

export interface Runtime {
  readonly id: string;
  /** The current child; events and syncs of an older child are ignored. */
  agent?: AgentProcess;
  /** Process lifecycle axis: `none | starting | ready | compacting | closing`. */
  process: ProcessPhase;
  starting?: Promise<AgentProcess>;
  /** Turn lifecycle axis: at most one run in `starting | streaming`, plus zero or more in `settling`. */
  readonly runs: Run[];
  epoch: number;
  seq: number;
  compactionReason?: CompactionReason;
  /** The last try to organize its memory failed (`ConversationState.organizeFailed`). */
  organizeFailed?: ConversationState["organizeFailed"];
  retry?: RetryStatus;
  model?: string;
  thinkingLevel?: string;
  /** The answer being streamed and the tools running now, so a client that subscribes mid-run sees them. */
  draft: LiveDraft;
  readonly turnFeed: TurnFeed;
  tailSentAt?: number;
  /** A running tool's newer output line held back by the throttle (`holdToolTail`). */
  tailTimer?: ReturnType<typeof setTimeout>;
  heldTail?: AgentEvent;
  readonly listeners: Set<Listener>;
  /** Serializes entry syncs so entries are broadcast in order. */
  sync: Promise<void>;
  /** Serializes command hand-off to Pi. */
  dispatch: Promise<unknown>;
  /** It waits for room for its process (src/process-room.ts): what is sent meanwhile is answered at once. */
  awaitingRoom: boolean;
  lastActive: number;
  idleTimer?: NodeJS.Timeout;
  /** Commands and internal calls queued or in flight (a conversation with any is never reclaimed). */
  pending: number;
  /** Questions its process is answering that are none of the conversation's (`borrowAgent`). */
  readonly borrowed: Set<Promise<unknown>>;
  /** Set while its Pi process is being stopped; a start waits for it. */
  closing?: Promise<void>;
  /** Its launch settings changed during a run: stop the process once the run settles (`recycle`). */
  stale?: boolean;
  /** The host's sign-in generation when the current child started (`ConversationHost.forgetModels`). */
  signIns?: number;
  /** Archiving: no new work is admitted. */
  retired: boolean;
  /** Counts Stops: a prompt queued in Gooko before a Stop is not handed over after it. */
  stopEpoch: number;
  /** A Stop on its way: over once the turn is, or its child was ended. What is sent meanwhile waits for it. */
  stopping?: Promise<unknown>;
  /** The messages that wait in the agent, as its `queue_update` events have them. */
  queuedItems: TrackedQueuedItem[];
  /** Messages taken here that Pi does not have yet, shown waiting on every device. */
  readonly handoff: Handoff;
  /** The message being handed to the agent, until its sender hears what became of it. */
  inFlight?: InFlight;
  /** Client connection that most recently sent a user prompt/steer/follow-up to this conversation. */
  lastClient?: ClientContext;
  /** Most recent non-abort actor that settled a turn in this conversation (for get_task & PR follow-up). */
  lastTurnActor?: CommandActor;
  /** Command keys whose input-vs-attention effect already ran (prevents double application across handoff + entry sync). */
  readonly appliedAttentionKeys: Set<string>;
  /** Server-measured durations from non-nested `tool_execution_end` events awaiting `toolResult` persistence. */
  readonly pendingToolDurations: Map<string, number>;
  /** Recently persisted `toolCallId -> entryId` pairs for bounded fallback updates if `tool_execution_end` lands late. */
  readonly recentToolResults: Map<string, string>;
  /** The `Dock.next` call the last broadcast dock named (`dockNextChanged`). */
  sentNext?: string;
}

export const emptyDraft = (): LiveDraft => ({ parts: [] });

export function createRuntime(id: string, retired: boolean): Runtime {
  return {
    id,
    process: "none",
    runs: [],
    epoch: 0,
    seq: 0,
    draft: emptyDraft(),
    turnFeed: { seq: 0, listeners: new Set() },
    awaitingRoom: false,
    lastActive: Date.now(),
    pending: 0,
    borrowed: new Set(),
    retired,
    stopEpoch: 0,
    queuedItems: [],
    handoff: new Handoff(),
    listeners: new Set(),
    appliedAttentionKeys: new Set(),
    pendingToolDurations: new Map(),
    recentToolResults: new Map(),
    sync: Promise.resolve(),
    dispatch: Promise.resolve(),
  };
}

export function isRuntimeBusy(r: Runtime | undefined, allowOnePending = false): boolean {
  if (!r) return false;
  const pendingBusy = allowOnePending ? r.pending > 1 : r.pending > 0;
  return Boolean(
    hasActiveRun(r.runs) ||
      hasSettlingRun(r.runs) ||
      isProcessTransientBusy(r.process) ||
      pendingBusy ||
      r.queuedItems.length > 0 ||
      r.handoff.toPublic([]).length > 0 ||
      r.starting ||
      r.retired ||
      r.closing,
  );
}

/** `goesOn`: with a new agent, for which the messages that wait go on waiting. True when a list the apps show changed. */
export function clearRuntimeForExit(runtime: Runtime, goesOn = false): boolean {
  clearTimeout(runtime.idleTimer);
  runtime.idleTimer = undefined;
  // A line held for the running tool is of the process that is gone, and at shutdown the store closes next.
  clearTimeout(runtime.tailTimer);
  runtime.tailTimer = undefined;
  runtime.heldTail = undefined;
  Object.assign(runtime, {
    process: "none" as ProcessPhase,
    retry: undefined,
    compactionReason: undefined,
    inFlight: undefined,
  });
  runtime.draft = emptyDraft();
  runtime.pendingToolDurations.clear();
  runtime.recentToolResults.clear();
  const started = runtime.handoff.clearStarted();
  if (goesOn) return started;
  const hadQueue = started || runtime.queuedItems.length > 0;
  runtime.queuedItems = [];
  return hadQueue;
}

/**
 * When the turn going on began, as every app counts it; undefined when none is (`ConversationState.turnStartedAt`). From
 * the run's opening until the message that began the turn is stored, then from that message: the newest one stored
 * before it is of an earlier turn, hours old after a pause.
 */
function turnStartedAt(runtime: Runtime, store: Pick<Store, "turnOpenedAt">): number | undefined {
  const run = activeRunOf(runtime.runs) ?? storingRunOf(runtime.runs);
  return run && Math.max(run.startedAt, store.turnOpenedAt(runtime.id) ?? 0);
}

export function buildConversationState(runtime: Runtime, store: Pick<Store, "turnOpenedAt" | "conversation">): ConversationState {
  const row = runtime.model && runtime.thinkingLevel ? undefined : store.conversation(runtime.id);
  const compacting = runtime.process === "compacting";
  const since = turnStartedAt(runtime, store);
  return {
    running: Boolean(runtime.agent?.running),
    // One that waits for its next agent is still the same turn to a reader, and so is one whose answer is still to be
    // stored: an app drops what was streamed of it once this is false.
    streaming: hasStreamingRun(runtime.runs) || Boolean(resumingRunOf(runtime.runs) ?? storingRunOf(runtime.runs)),
    ...(since === undefined ? {} : { turnStartedAt: since }),
    ...(runtime.awaitingRoom && store.conversation(runtime.id)?.status !== "preparing" ? { queued: true } : {}),
    ...(compacting ? { compacting: true, ...(runtime.compactionReason ? { compactionReason: runtime.compactionReason } : {}) } : {}),
    ...(runtime.retry ? { retry: runtime.retry } : {}),
    ...(runtime.organizeFailed ? { organizeFailed: runtime.organizeFailed } : {}),
    model: runtime.model ?? row?.model ?? undefined,
    thinkingLevel: runtime.thinkingLevel ?? row?.thinking ?? undefined,
  };
}

export function buildConversationInfo(row: ConversationRow, runtime: Runtime | undefined, extra?: ListedExtras): ConversationInfo {
  const running = activeRunOf(runtime?.runs) !== undefined;
  const { waiting, ...shown } = extra ?? {};
  const mark = row.kind === "main" || row.kind === "assistant" ? rowMark({ needs: waiting, running, unread: row.unread }) : undefined;
  return {
    id: row.id,
    kind: row.kind,
    userId: row.userId,
    title: row.title,
    cwd: row.cwd,
    project: row.project ?? undefined,
    branch: row.branch ?? undefined,
    origin: row.origin,
    setup: row.status,
    error: row.error ?? undefined,
    ...(row.doneAt ? { doneAt: row.doneAt } : {}),
    running,
    createdAt: row.createdAt,
    extraDirs: row.extraDirs,
    ...(row.workspaces.length ? { workspaces: row.workspaces } : {}),
    model: row.model ?? runtime?.model,
    unread: row.unread,
    updatedAt: row.lastActivityAt ?? row.createdAt,
    preview: row.lastPreview ?? undefined,
    ...(row.firstMessage !== null ? { unsentMessage: row.firstMessage, unsentFiles: row.firstFiles } : {}),
    ...(runtime?.lastClient ? { lastClientDeviceId: runtime.lastClient.deviceId } : {}),
    ...shown,
    ...(mark ? { mark } : {}),
  };
}

/** Resolves and ownership-checks any `fileIds` carried by an `edit` queue mutation. */
export function resolveQueueMutationFiles(store: Store, conversationId: string, mutation: QueueMutation): QueueMutation {
  if (mutation.action !== "edit" || mutation.fileIds === undefined) return mutation;
  const conv = store.conversation(conversationId);
  if (!conv) throw refusalError(REFUSALS.noConversation(conversationId), "not_found");
  return { action: "edit", itemId: mutation.itemId, text: mutation.text, files: store.files.resolveOwned(conv.userId, mutation.fileIds) };
}

/** How a snapshot's parts are said to the apps. */
export interface SnapshotWords {
  readonly entries: (rows: readonly EntryRow[]) => ProjectedEntry[];
  readonly info: (row: ConversationRow) => ConversationInfo;
}

export function buildSnapshotMessage(
  id: string,
  runtime: Runtime,
  store: Store,
  draft: LiveDraft,
  unsent: readonly QueuedMessage[],
  say: SnapshotWords,
  since?: { readonly seq: number; readonly entryId: string; readonly mediaRev?: number },
): ServerMessage {
  const total = store.entryCount(id);
  const initialMediaRev = store.files.mediaRev(id);
  const row = store.conversation(id);
  const listed = !row || (row.kind !== "run" && row.status !== "archived");
  const info = listed ? {} : { info: say.info(row) };
  const state = buildConversationState(runtime, store);
  const base = { t: "snapshot" as const, conversation: id, epoch: runtime.epoch, seq: runtime.seq, total, state, draft, unsent, ...info };
  const mediaRevMatches = (since?.mediaRev ?? 0) === initialMediaRev;
  if (since && mediaRevMatches && Number.isSafeInteger(since.seq) && since.seq > 0 && since.entryId && store.entryIdAt(id, since.seq) === since.entryId) {
    const newer = store.entriesAfter(id, since.seq, 51);
    if (newer.length <= 50) {
      const entries = newer.length === 0 ? [] : say.entries(newer);
      if (entries.length === newer.length) {
        return { ...base, mediaRev: store.files.mediaRev(id), delta: true, baseSeq: since.seq, entries };
      }
    }
  }
  const entries = say.entries(alignedEntries(store, id, 50));
  return { ...base, mediaRev: store.files.mediaRev(id), entries };
}

/** A snapshot for an app that gets the turn as one value: as far as it was told of it, so what comes next goes on from there. */
export function turnSnapshot(snapshot: ServerMessage, runtime: Runtime, dock: Dock): ServerMessage {
  if (snapshot.t !== "snapshot") return snapshot;
  const { seq, turn, untold = Number.POSITIVE_INFINITY } = runtime.turnFeed;
  const entries = snapshot.entries.filter((entry) => entry.seq < untold);
  const total = snapshot.total - (snapshot.entries.length - entries.length);
  return { ...snapshot, seq, entries, total, dock, now: Date.now(), ...(turn ? { turn } : {}) };
}

/** Whether an app has it open. */
export const isWatched = ({ listeners, turnFeed }: Runtime): boolean => listeners.size + turnFeed.listeners.size > 0;

const listenersOf = (runtime: Runtime, turn = false): Set<Listener> => (turn ? runtime.turnFeed : runtime).listeners;

export function watch(runtime: Runtime, listener: Listener, turn: boolean | undefined, left: () => void): () => void {
  listenersOf(runtime, turn).add(listener);
  return () => {
    listenersOf(runtime, turn).delete(listener);
    left();
  };
}

/** Whoever has it open gets a snapshot, each of the kind it asked for. */
export function tellAnew(runtime: Runtime, snapshot: (turn: boolean) => ServerMessage): void {
  for (const turn of [false, true]) {
    const listeners = [...listenersOf(runtime, turn)];
    if (listeners.length === 0) continue;
    const message = snapshot(turn);
    for (const listener of listeners) listener(message);
  }
}

/**
 * The newest `limit` entries before `beforeSeq`, oldest first, reaching back to where the turn they cut into began
 * (src/shared/turn-start.ts): a snapshot or a history page never starts inside a turn. A turn longer than
 * `TURN_REACH_MAX` entries is cut where it is, and its start comes with the pages above. Always one contiguous run of seq.
 */
export function alignedEntries(store: Store, id: string, limit: number, beforeSeq = Number.MAX_SAFE_INTEGER): EntryRow[] {
  const rows = store.entries(id, limit, beforeSeq);
  const first = rows[0];
  const last = rows[rows.length - 1];
  if (!first || !last || rows.length < limit || first.seq <= 1) return rows;
  const start = store.turnStartBetween(id, Math.max(1, last.seq - TURN_REACH_MAX + 1), first.seq);
  if (start === undefined || start === first.seq) return rows;
  return [...store.entriesAfter(id, start - 1, first.seq - start), ...rows];
}

/** The queue as clients see it: what the model reads leaves it when it is in the conversation. */
export const publicQueue = ({ handoff, queuedItems }: Runtime) => toPublicQueue([...handoff.taken, ...queuedItems]);

export function buildConversationDock(
  runtime: Runtime | undefined,
  store: Store,
  id: string,
  notices: readonly DockNotice[],
  /** The `ask_user` call waiting in the running turn (src/conversation-asks.ts): its card shows while the turn runs, as do those it goes on without. */
  inTurnCall?: string,
): Dock {
  const queue = runtime ? publicQueue(runtime) : [];
  const handoff = runtime ? runtime.handoff.toPublic(runtime.queuedItems) : [];
  const notes = fitPendingNotes(store.pendingNotes(id));
  const rawAttention = store.attention.openItems(id);
  const starting = hasStartingRun(runtime?.runs);
  const attention =
    starting || hasStreamingRun(runtime?.runs)
      ? rawAttention.flatMap((item) => {
          if (item.kind === "question" && (item.payload.keepsWorking || item.id === inTurnCall)) return [{ ...item, inTurn: true as const }];
          return starting && item.kind !== "secret" && item.submitting ? [item] : [];
        })
      : rawAttention;
  const next = dockNext(runtime, store, id, queue.length + handoff.length + rawAttention.length);
  return { queue, handoff, notes, attention, notices, ...(next ? { next } : {}) };
}

/** `Dock.next` (src/dock-next.ts): only while nothing runs (a settling run is done) and nothing is queued, handed over or open. */
function dockNext(runtime: Runtime | undefined, store: Store, id: string, waiting: number): DockNext | undefined {
  if (waiting > 0 || hasStreamingRun(runtime?.runs) || hasStartingRun(runtime?.runs)) return undefined;
  const rows = store.entries(id, DOCK_NEXT_REACH);
  return dockNextOf(rows, () => store.roundBefore(id, rows[0]!.seq).map((row) => row.entry));
}

/** Whether `Dock.next` changed since the dock was last broadcast (a turn ended on quick replies, or they went). */
export const dockNextChanged = (runtime: Runtime, store: Store): boolean =>
  runtime.sentNext !== buildConversationDock(runtime, store, runtime.id, []).next?.callId;

/** A window of the conversation around `anchorSeq` (`<= 0`: the latest tail, for archived sessions and session-PR hits). */
export function buildHistoryAround(
  store: Store,
  runtime: Runtime | undefined,
  row: ConversationRow,
  at: { readonly anchorSeq: number; readonly before: number; readonly after: number },
  project: (rows: readonly EntryRow[], fit: (entries: ProjectedEntry[]) => ProjectedEntry[]) => ProjectedEntry[],
  info: ConversationInfo,
): HistoryAroundResponse {
  const id = row.id;
  const total = store.entryCount(id);
  const lastSeq = store.lastSeq(id);
  const requestSeq = at.anchorSeq > 0 ? Math.min(Math.floor(at.anchorSeq), Math.max(1, lastSeq)) : 0;
  const window = store.entriesAround(id, requestSeq, at.before, at.after, TURN_REACH_MAX);
  const effectiveAnchor = requestSeq > 0 ? requestSeq : lastSeq;
  const entries = project(window.entries, (projected) => fitProjectedAround(projected, effectiveAnchor));
  const droppedOlder = window.entries.length > 0 && entries.length > 0 && entries[0]!.seq > window.entries[0]!.seq;
  const droppedNewer = window.entries.length > 0 && entries.length > 0 && entries[entries.length - 1]!.seq < window.entries[window.entries.length - 1]!.seq;
  return {
    conversation: id,
    epoch: runtime?.epoch ?? 0,
    total,
    anchorSeq: effectiveAnchor,
    entries,
    hasOlder: window.hasOlder || droppedOlder,
    hasNewer: window.hasNewer || droppedNewer,
    archived: row.status === "archived",
    info,
  };
}

/** Whether one of these conversations other than `id` and `except` is running a turn now. */
export function othersRun(runtimes: Iterable<Runtime>, id: string, except: ReadonlySet<string>): boolean {
  return [...runtimes].some((r) => r.id !== id && !except.has(r.id) && hasActiveRun(r.runs));
}

/** Whether a conversation's process can be stopped now: idle, nothing queued, not starting or closing. */
export function isReclaimable(r: Runtime): boolean {
  return Boolean(r.agent?.running && r.process === "ready" && !hasActiveRun(r.runs) && r.pending === 0 && r.borrowed.size === 0 && !r.starting && !r.closing);
}

/** The conversations whose process may be stopped for room: the least recently used first, one a command will wake (`awaitsJob`) last. */
export function reclaimOrder(alive: readonly (readonly [string, Runtime])[], awaitsJob: (id: string) => boolean): string[] {
  const idle = alive.filter(([, r]) => isReclaimable(r)).map(([id, r]) => ({ id, at: r.lastActive, awaits: Number(awaitsJob(id)) }));
  return idle.sort((a, b) => a.awaits - b.awaits || a.at - b.at).map(({ id }) => id);
}

/** Sets the model (provider/id) and the thinking level, each where given; what Pi made of them. */
export async function setAgentModel(agent: AgentProcess, model?: string, thinking?: string): Promise<AgentState> {
  const [provider = "", ...rest] = model?.split("/") ?? [];
  if (model) await agent.call({ type: "set_model", provider, modelId: rest.join("/") });
  if (thinking) await agent.call({ type: "set_thinking_level", level: thinking as ThinkingLevel });
  return agent.getState();
}

/**
 * Asks a running Pi something outside its conversation's turns: it stays until it has answered, whoever wants it
 * stopped (`isReclaimable`, `ConversationHost.#ensure`), and one marked to relaunch meanwhile does so then. The
 * conversation does not count as busy for it.
 */
export async function borrowAgent<T>(r: Runtime, ask: () => Promise<T>, recycle: (id: string) => Promise<unknown>): Promise<T> {
  const answer = ask();
  r.borrowed.add(answer);
  try {
    return await answer;
  } finally {
    r.borrowed.delete(answer);
    if (r.stale) void recycle(r.id).catch(() => undefined);
  }
}

/**
 * Marked to relaunch while busy (`recycle`) and now between turns: work queued meanwhile (a wake, routine results) kept
 * it from closing at the end of the run, and goes to a new child rather than this one.
 */
export const isOutdated = (r: Runtime): boolean => Boolean(r.process === "ready" && r.agent?.running && r.stale && !r.retired && !hasActiveRun(r.runs));

/** Stops an outdated child once it has answered what it is being asked; false when it turns out to be in a run. */
export async function stopOutdated(r: Runtime): Promise<boolean> {
  while (true) {
    while (r.borrowed.size > 0) await Promise.allSettled(r.borrowed);
    const { agent } = r;
    if (!agent || !isOutdated(r)) return true;
    // Pi's own state has the last word: a run it has begun shows here only from agent_start.
    const state = await borrowAgent(
      r,
      () => agent.getState(),
      async () => undefined,
    ).catch((error) => {
      if (agent.running) throw error;
    });
    if (!state || r.agent !== agent || !isOutdated(r)) return true;
    if (state.isStreaming || state.isCompacting) return false;
    if (r.borrowed.size > 0) continue; // asked something else meanwhile
    clearTimeout(r.idleTimer);
    await closeAgent(r, agent);
    return true;
  }
}

/** Stops `agent` after a final projection sync; a start of the same conversation waits for this. */
export function closeAgent(runtime: Runtime, agent: AgentProcess): Promise<void> {
  runtime.process = "closing";
  runtime.stale = false;
  const closing = (async () => {
    await runtime.sync;
    await agent.stop();
    if (agent.running) agent.kill("SIGKILL");
  })();
  runtime.closing = closing.finally(() => {
    if (runtime.closing === tracked) {
      runtime.closing = undefined;
      if (runtime.agent === agent && runtime.process === "closing") runtime.process = "none";
    }
  });
  const tracked = runtime.closing;
  return tracked;
}

/**
 * Binds a `disposition: "started"` prompt to its run (promoting a `background` starting run if claimed). Its hand-off
 * is marked started, so it shows until the run's message is stored, unless that run's sync is over already or it is an
 * answer its turn went on with (`resumed`), which is stored as the result of the call.
 */
export function resolveStartedPromptRun(
  runtime: Runtime,
  store: Store,
  id: string,
  key: string,
  promptRunId: string | undefined,
  resumed: boolean,
  onRunningChanged?: () => void,
): void {
  let targetRunId = promptRunId;
  if (!targetRunId) {
    const existing = activeRunOf(runtime.runs);
    if (existing) {
      if (existing.kind === "background" && existing.phase === "starting") existing.kind = "prompt";
      targetRunId = existing.id;
    } else {
      const opened = beginStartingRun(runtime.runs, "prompt", store.lastSeq(id));
      if (opened) {
        targetRunId = opened.id;
        onRunningChanged?.();
      }
    }
    if (targetRunId) store.setCommandRunId(key, targetRunId);
  }
  if (targetRunId && !resumed && awaitsItsMessage(runtime.runs, targetRunId)) runtime.handoff.started(key);
}

/** The agent's `queue_update`: a prompt on its way that waits now is bound to the active run, and needs none of its own. */
export function adoptQueueUpdate(runtime: Runtime, store: Store, { waiting, taken }: Omit<QueueUpdate, "type">, onRunningChanged?: () => void): void {
  const { inFlight } = runtime;
  const read = runtime.queuedItems.find((item) => item.id === taken);
  if (read) {
    // It is of the run that goes on. Between two it begins the next, which may have a compaction to wait for before its
    // `agent_start`; a prompt on its way that counted on beginning that one will wait for it.
    if (inFlight?.runId && cancelStartingRun(runtime.runs, { id: inFlight.runId })) inFlight.runId = undefined;
    const isNext = !hasActiveRun(runtime.runs);
    const run = activeRunOf(runtime.runs) ?? beginStartingRun(runtime.runs, "prompt", store.lastSeq(runtime.id));
    store.setCommandRunId(read.commandKey, run?.id ?? null);
    runtime.handoff.took(read);
    if (isNext) onRunningChanged?.();
  }
  runtime.queuedItems = arrangeAs(waiting, [...runtime.queuedItems, ...(inFlight ? [inFlight.item] : [])]);
  if (!inFlight || inFlight.taken || !runtime.queuedItems.some((item) => item.id === inFlight.item.id)) return;
  if (inFlight.runId && cancelStartingRun(runtime.runs, { id: inFlight.runId })) onRunningChanged?.();
  store.setCommandRunId(inFlight.item.commandKey, activeRunOf(runtime.runs)?.id ?? null);
  inFlight.runId = undefined;
  inFlight.taken = true;
  inFlight.isOfRun = true;
}

/** Cancels a `background` starting run, or hands it over to an in-flight user prompt that does not yet own a run. */
export function cancelOrClaimBackgroundRun(runtime: Runtime, store: Store): "claimed" | "cancelled" | "none" {
  const bg = startingRunOf(runtime.runs);
  if (bg?.kind !== "background") return "none";
  const { inFlight } = runtime;
  if (inFlight && !inFlight.taken && !inFlight.runId) {
    bg.kind = "prompt";
    inFlight.runId = bg.id;
    store.setCommandRunId(inFlight.item.commandKey, bg.id);
    return "claimed";
  }
  return cancelStartingRun(runtime.runs, { id: bg.id }) ? "cancelled" : "none";
}

/**
 * If a prompt sent during `settledRunId` is still in flight across settle, open Run N+1 in `starting`.
 * True when it did: the conversation runs on without a pause, but from a new time the apps must hear about.
 */
export function promoteInFlightOnSettle(runtime: Runtime, store: Store, id: string, settledRunId: string): boolean {
  const { inFlight } = runtime;
  if (!inFlight || inFlight.taken || inFlight.runId || settledRunId !== inFlight.sentDuringRunId || hasActiveRun(runtime.runs)) return false;
  const nextRun = beginStartingRun(runtime.runs, "prompt", store.lastSeq(id));
  if (!nextRun) return false;
  inFlight.runId = nextRun.id;
  store.setCommandRunId(inFlight.item.commandKey, nextRun.id);
  return true;
}

/** Captures a non-nested `tool_execution_end.durationMs` and serializes a fallback SQLite update behind `runtime.sync`. */
export function recordToolDuration(runtime: Runtime, store: Store, id: string, callId: string, durationMs: unknown): void {
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 0 || durationMs > 86_400_000) return;
  const rounded = Math.round(durationMs);
  if (runtime.pendingToolDurations.size >= 500) {
    const oldest = runtime.pendingToolDurations.keys().next().value;
    if (oldest !== undefined) runtime.pendingToolDurations.delete(oldest);
  }
  runtime.pendingToolDurations.set(callId, rounded);
  runtime.sync = runtime.sync
    .then(() => {
      if (!runtime.pendingToolDurations.has(callId)) return;
      const entryId = runtime.recentToolResults.get(callId);
      if (!entryId) return;
      store.setToolDuration(id, entryId, rounded);
      runtime.pendingToolDurations.delete(callId);
    })
    .catch(() => undefined);
}

/** Externalizes inline base64 images on unseen entries into the content-addressed files store before persisting. */
export function externalizeFreshEntries(
  home: GookoHome,
  store: Store,
  conversationId: string,
  entries: readonly { id: string }[],
): {
  readonly fresh: { id: string }[];
  readonly inlineFiles: Map<string, readonly { readonly index: number; readonly file: FileObject }[]>;
} {
  const known = store.knownEntryIds(
    conversationId,
    entries.map((entry) => entry.id),
  );
  const fresh: { id: string }[] = [];
  const inlineFiles = new Map<string, readonly { readonly index: number; readonly file: FileObject }[]>();
  for (const entry of entries) {
    if (known.has(entry.id)) continue;
    const ext = externalizeEntryImages(home, entry);
    fresh.push(ext.entry);
    if (ext.images.length > 0) inlineFiles.set(entry.id, ext.images);
  }
  return { fresh, inlineFiles };
}

/** Records recently persisted `toolResult` rows and consumes matched pending durations. */
export function trackPersistedToolResults(
  runtime: Runtime,
  added: readonly { readonly entryId: string; readonly entry: unknown; readonly toolDurationMs?: number }[],
): void {
  for (const row of added) {
    const msg = (row.entry as { message?: { role?: unknown; toolCallId?: unknown } } | null)?.message;
    if (msg?.role !== "toolResult" || typeof msg.toolCallId !== "string") continue;
    if (row.toolDurationMs !== undefined) runtime.pendingToolDurations.delete(msg.toolCallId);
    if (runtime.recentToolResults.size >= 64) {
      const oldest = runtime.recentToolResults.keys().next().value;
      if (oldest !== undefined) runtime.recentToolResults.delete(oldest);
    }
    runtime.recentToolResults.set(msg.toolCallId, row.entryId);
  }
}

/** Answers that reach nobody any more give their cards back; not those on their way, waiting or `taken`. Returns how many. */
export function releaseClaims(
  { id, queuedItems }: Runtime,
  store: Store,
  onTheirWay: Iterable<string>,
  taken: readonly { readonly key: string }[] = [],
): number {
  const keep = new Set([...onTheirWay, ...queuedItems.map((item) => item.commandKey), ...taken.map(({ key }) => key)]);
  let released = 0;
  containIn(id, "releasing its answers", () => {
    released = store.attention.releaseAnswerClaimsForConversation(id, keep, { silentChanged: true });
  });
  return released;
}
