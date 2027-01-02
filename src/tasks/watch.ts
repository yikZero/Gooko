// Keeps tasks in step with what happens to their sessions. Where a task stands is worked out when read, so nothing here
// stores it; what this does is the few things that have to happen at a moment: the marks of the last stop go when a new
// turn begins, the to-do line a turn ends on is written as one, a merged pull request finishes a task, a
// park ends when its time comes or its task needs its person, a task that newly needs its person is notified once, and
// what the server tidies up by itself (src/tasks/cleanup.ts) is done: a task nothing moved on for a week is finished
// when it is ready and asked about otherwise, and a finished one's folder is put away.

import { contain } from "../contain.ts";
import type { ConversationHost, SettledRun } from "../conversations.ts";
import { lastAssistantFromEntries } from "../gooko/helpers.ts";
import type { GookoHome } from "../home.ts";
import type { Jobs } from "../jobs/jobs.ts";
import { type JobWait, waitedFor } from "../jobs/wait.ts";
import { type ClientLanguage, say } from "../local-text.ts";
import { log } from "../log.ts";
import { mainOf } from "../people.ts";
import { inboxEvent } from "../push/inbox.ts";
import { pushEvent } from "../push/notice.ts";
import type { PushNotifyEvent } from "../push/routing.ts";
import { clientUiLanguage, noteOwnMessage } from "../reply-language.ts";
import type { PutAwayOptions } from "../sessions/archive.ts";
import { type ChecksStand, checksFor, checksOf } from "../sessions/checks-watch.ts";
import type { PrLook } from "../sessions/pr-look.ts";
import { loadPersonSettings } from "../settings.ts";
import { badgeTone } from "../shared/pr-tone.ts";
import type { ConversationRow, Kind, Store } from "../store.ts";
import { extractPreview } from "../store-format.ts";
import { cleanupCandidates, hasDraft, weekOldTasks } from "./cleanup.ts";
import { HandBacks } from "./hand-backs.ts";
import type { PrsMerged } from "./prs.ts";
import { DONE_BY_SERVER, type HandedBack, parkCovers, parkDue, type SessionFacts, sessionFacts } from "./state.ts";
import type { SuggestionRow } from "./suggestions.ts";
import { Tasks, type TaskTransition, type TaskView } from "./tasks.ts";

/** The least time between two looks at the tasks for what sessions say as they work. */
const SAID_EVERY_MS = 15_000;

type Host = Pick<ConversationHost, "conversationInfo" | "isRunning" | "watchList"> &
  Partial<Pick<ConversationHost, "isSettling" | "askWaiting" | "awaitsRoom" | "listChanged">>;

/** Whether a session is in a turn that goes on by itself: not one held by an `ask_user` card, which waits on its person. */
export const atWork = (host: Pick<Host, "isRunning" | "askWaiting">, id: string): boolean => host.isRunning(id) && host.askWaiting?.(id) === undefined;

/** What stands in the way of a merge, as a row says it: the checks that failed, by name, else a conflict. */
const CHECKS_NAMED = 3;
function badLine(language: ClientLanguage | undefined, { failed: names, conflicts }: NonNullable<ChecksStand["bad"]>): string {
  const shown = names.slice(0, CHECKS_NAMED);
  const more = names.length - shown.length;
  if (!shown.length) {
    const several = conflicts.length > 1;
    const numbers = (between: string) => conflicts.map((n) => `#${n}`).join(between);
    return say(language, `${several ? "PRs" : "PR"} ${numbers(", ")} ${several ? "have" : "has"} conflicts`, `PR ${numbers("、")} 有冲突`);
  }
  return say(
    language,
    `${names.length > 1 ? "Checks" : "Check"} failed: ${shown.join(", ")}${more ? ` and ${more} more` : ""}`,
    `检查失败：${shown.join("、")}${more ? ` 等 ${names.length} 项` : ""}`,
  );
}

/**
 * A session's last reply, while it is the last word: a message of its person's after it (a turn that
 * was cut before it answered) makes its error and its to-do line stale.
 */
function lastWord(store: Store, id: string) {
  const seq = store.lastReplySeq(id);
  return seq === undefined ? undefined : lastAssistantFromEntries(store.entries(id, 1, seq + 1));
}

/** The same with its to-do line, which may come with a `wrap_up` of the round before it (`replyWrapUp`). */
function lastWordWithTodo(store: Store, id: string, afterSeq: number, runsAgain: boolean) {
  // The message that began the next turn may be stored already: this one's last word is before it.
  const seq = runsAgain ? store.assistantEntriesBefore(id, Number.MAX_SAFE_INTEGER, 1)[0]?.seq : store.lastReplySeq(id);
  return seq === undefined ? undefined : lastAssistantFromEntries([...store.roundBefore(id, seq), ...store.entries(id, 1, seq + 1)], afterSeq);
}

/**
 * What the server knows about a session now, as a task's state needs it. `command`: the background command it waits for.
 * `handedBack`: where its result stands with its assistant.
 */
export function sessionFactsOf(
  store: Store,
  host: Pick<Host, "conversationInfo" | "isRunning" | "isSettling" | "askWaiting" | "awaitsRoom">,
  id: string,
  command?: JobWait,
  handedBack?: HandedBack,
): SessionFacts {
  const row = store.conversation(id);
  if (!row || row.status === "archived") return { phase: "none" };
  const tone = badgeTone(host.conversationInfo(id)?.pr);
  // A turn that is settling has not said where it stopped yet (its to-do line is written once it has settled): still
  // running, not idle, so nothing reads it as stopped with nothing open (a merged pull request would mark it ready).
  // A turn waiting on its `ask_user` card waits on its person (src/conversation-asks.ts), as a parked one does. One that
  // goes on without the answer needs it too: the sooner it comes, the less is left waiting for it.
  const works = atWork(host, id);
  const asksMeanwhile = (works || command !== undefined) && store.attention.asksWhileWorking(id);
  const running = (works && !asksMeanwhile) || host.isSettling?.(id) === true;
  const preparing = row.status === "preparing";
  const waitsFor = asksMeanwhile ? undefined : command;
  // It waits for room for its process: it starts by itself. One that also waits for its folder says that.
  const queued = !preparing && host.awaitsRoom?.(id) === true;
  if (running || queued || preparing || waitsFor) return sessionFacts({ exists: true, running, queued, preparing, waitsFor });
  const handed = handedBack ? { handedBack } : {};
  // Its own words for what went wrong when it left some; else that much, in the person's language (a card shows it).
  if (row.status === "failed") {
    const lastError = row.error || say(clientUiLanguage(store, row.userId), "Setup failed", "初始化失败");
    return sessionFacts({ exists: true, running: false, setupFailed: true, lastError, ...handed });
  }
  // It has not begun: what it was to do never reached it, and waits for its person to send it again.
  if (row.firstMessage !== null) {
    const lastError = say(clientUiLanguage(store, row.userId), "The first message wasn’t sent", "第一条消息未能发出");
    return sessionFacts({ exists: true, running: false, lastError, ...handed });
  }
  const askQuestions = store.attention.questionSummaries(id);
  const secret = store.attention.firstOpenSecret(id);
  const secretLabel = secret?.label || secret?.name;
  const pendingQuestions =
    askQuestions.length > 0
      ? askQuestions
      : secretLabel
        ? [say(clientUiLanguage(store, row.userId), `Authorize secret “${secretLabel}”`, `授权密钥「${secretLabel}」`)]
        : [];
  // A question comes before an error (`sessionFacts`): then the entries need not be read.
  const last = pendingQuestions.length > 0 ? undefined : lastWord(store, id);
  // Which checks count is known where they were read (src/sessions/checks-watch.ts); else the badge's all.
  const checks = tone === "draft" ? undefined : checksOf(store, id, Date.now());
  return sessionFacts({
    exists: true,
    running: false,
    ...(last?.error ? { lastError: last.error } : {}),
    pendingQuestions,
    unread: row.unread,
    checksPending: checks ? checks.pending : tone === "pending",
    prOpen: checks ? checks.ready : tone === "open",
    ...(checks?.bad ? { [checks.bad.forSession ? "checksToFix" : "checksFailed"]: badLine(clientUiLanguage(store, row.userId), checks.bad) } : {}),
    followUp: store.tasks.followUpOf(id),
    ...handed,
  });
}

/**
 * The notification of a task that newly needs its person, or undefined when this change tells them nothing new: once
 * on entering `blocked` and once on entering `yours`, never for news, parked, quiet, a result ready to finish (it
 * waits on the list; `returned`: unless the assistant that had it never looked). A park whose time came is told by the watch when
 * it ends it (`woke`), not here; a follow-up's result was told by its own note. `reported`: the assistant that opened it
 * has looked at its result, and its reply is the one notification. The body starts with why, as the task list
 * words it, so it reads on its own under the task's title.
 */
export function taskNotification(home: GookoHome, store: Store, transition: TaskTransition, reported = false, returned = false): PushNotifyEvent | undefined {
  const { task, from } = transition;
  // A task just made says nothing yet; what was already so at the last start is not news; nor is what its person did.
  if (from === undefined || reported || transition.byPerson || transition.told || task.status.silent) return undefined;
  const { attention, reason } = task.status;
  const line = reason === "todo" ? (task.needsText ?? undefined) : task.status.line;
  if (attention !== "blocked" && attention !== "yours") return undefined;
  const words = (en: string, zh: string) => say(clientUiLanguage(store, task.userId), en, zh);
  const status =
    reason === "todo"
      ? words("Ready to review", "等你查看")
      : reason === "failed"
        ? words("Stopped on an error", "运行出错")
        : // A session's own question is already notified when its turn ends (src/push/triggers.ts); one its
          // assistant wrote on the task (no card in the session) is not.
          reason === "question" && task.needsKind === "input"
          ? words("Needs your answer", "等你回答")
          : reason === "ready" && returned
            ? words("Can be marked as done", "可完成")
            : undefined;
  return status ? taskEvent(home, store, task, status, line) : undefined;
}

/** A park's time came (`TaskWatch` ends it): its task is back on its person's list, told once. */
export function parkNotification(home: GookoHome, store: Store, task: TaskView): PushNotifyEvent {
  const status = say(clientUiLanguage(store, task.userId), "Time’s up", "到时间了");
  return taskEvent(home, store, task, status, task.status.line);
}

/** Told in its conversation, under its title; one stopped on its person as a question is (`byPress` in src/push/routing.ts). */
function taskEvent(home: GookoHome, store: Store, task: TaskView, status: string, line: string | undefined): PushNotifyEvent {
  const body = line ? say(clientUiLanguage(store, task.userId), `${status}: ${line}`, `${status}：${line}`) : status;
  const kind = task.status.attention === "blocked" ? "ask_user" : "reply";
  return pushEvent({ home, store }, task.userId, task.id, { title: task.title, body, kind });
}

/**
 * What follows the tasks: the app icon's count (how many stop on each person, and when that number moved), and the
 * inbox's notice (which of its tasks are still their person's turn).
 */
type AppBadge = {
  countBlockedTasks(count: (userId: string) => number): void;
  syncBadge(userId: string): void;
  onTasksChanged(userId: string, yours: ReadonlySet<string>): void;
};

/** What became of a task's pull requests, as the note it is finished with. */
export function mergedNote(language: ClientLanguage | undefined, { merged, closed }: Pick<PrsMerged, "merged" | "closed">): string {
  const list = (numbers: readonly number[], between: string) => numbers.map((n) => `#${n}`).join(between);
  const en = `${merged.length > 1 ? "PRs" : "PR"} ${list(merged, ", ")} merged${closed.length ? `, ${list(closed, ", ")} closed` : ""}`;
  return say(language, en, `PR ${list(merged, "、")} 已合并${closed.length ? `，${list(closed, "、")} 已关闭` : ""}`);
}

const blockedIn = (tasks: readonly TaskView[]): number => tasks.filter((task) => task.status.attention === "blocked").length;

const yoursIn = (tasks: readonly TaskView[]): ReadonlySet<string> => new Set(tasks.filter((task) => task.status.attention === "yours").map((task) => task.id));

export class TaskWatch {
  readonly tasks: Tasks;
  readonly #home: GookoHome;
  readonly #store: Store;
  readonly #host: Host;
  readonly #notify: (event: PushNotifyEvent) => void;
  /** Looks for the sessions' pull requests on GitHub: nothing is finished or deleted for a merge it is not sure of. */
  prs?: Pick<PrLook, "sure" | "want" | "look" | "turnStarted">;
  /** Stops what a finished session left running: its commands, its start script. */
  stopWork?: (sessionId: string) => void;
  /** Whose each task is that stopped. */
  readonly handBacks: HandBacks;
  /** Hands an assistant a task's result that waited for the checks, and tells it of a result of theirs alone. */
  wakes?: { readonly wake: (assistant: string, task: string) => void; readonly tell: (assistant: string, task: string) => void };
  /** The background commands, for the one a session waits for (`waitedFor`). */
  commands?: Pick<Jobs, "waits" | "list" | "awaited">;
  /** The sessions seen running at the last list change, to tell a turn's start and end. */
  readonly #running = new Set<string>();
  /** Finished sessions whose folder is being put away, and the ones where that just failed. */
  readonly #puttingAway = new Set<string>();
  readonly #archive: ((sessionId: string, options: PutAwayOptions) => Promise<{ readonly note: string } | undefined>) | undefined;
  /** Each person's tasks stopped on them at the last look (what the app icon's count adds to the unread chats). */
  readonly #blocked = new Map<string, number>();
  readonly #badge: AppBadge | undefined;
  /** Tasks back with their person whose assistant did not get to tell them. */
  readonly #returned = new Set<string>();
  /** Sessions that ran since their tasks were last looked at: a turn that ended where the last one did is news all the same. */
  readonly #ranSince = new Set<string>();
  readonly #listeners = new Set<(userId: string, tasks: readonly TaskView[], suggestions: readonly SuggestionRow[]) => void>();
  /** Each person's waiting suggestions as last sent, to tell when they changed. */
  readonly #suggested = new Map<string, string>();
  /** What each session at work last said in its turn, on one line: what its row shows. */
  readonly #says = new Map<string, string>();
  /** When the tasks were last looked at because a session said something, and the next such look. */
  #saidLookAt = 0;
  #saidTimer: NodeJS.Timeout | undefined;
  readonly #clock: NodeJS.Timeout;
  #timer: NodeJS.Timeout | undefined;
  /** A look at the moment the soonest park ends (the hourly one would be up to an hour late). */
  #parkTimer: NodeJS.Timeout | undefined;
  #parkTimerAt: number | undefined;
  #stopped = false;

  constructor(
    home: GookoHome,
    store: Store,
    host: Host,
    notify: (event: PushNotifyEvent) => void,
    /** Archives a session by the usual rules (what cannot be deleted safely is kept; `deleteBranch`: a local branch its merged pull request covers goes too). */
    archive?: (sessionId: string, options: PutAwayOptions) => Promise<{ readonly note: string } | undefined>,
    /** The app icon's count (src/push/service.ts): it adds each person's tasks stopped on them, and is synced when that number moves. */
    badge?: AppBadge,
  ) {
    this.#archive = archive;
    this.#badge = badge;
    this.#home = home;
    this.#store = store;
    this.#host = host;
    this.#notify = notify;
    this.handBacks = new HandBacks({
      rows: store.handBacks,
      now: Date.now,
      unread: (assistant, task) => store.pendingNoteSubjects(assistant, { actionOnly: true }).includes(task),
      working: (assistant) => atWork(host, assistant),
      there: (assistant) => store.conversation(assistant)?.status === "ready",
      awaitsJob: (assistant) => {
        const row = store.conversation(assistant);
        return row !== undefined && this.commands?.awaited(row) === true;
      },
      checks: (task) => checksFor(store, task, Date.now()),
      wake: (assistant, task) => this.wakes?.wake(assistant, task),
      tell: (assistant, task) => this.wakes?.tell(assistant, task),
      checksCame: ({ task, todo }) => this.tasks.checksCame(task, todo),
      returned: ({ task, assistant }, quietly) => {
        const row = store.conversation(assistant);
        const name = row?.title ?? "Gooko";
        const text = say(row && clientUiLanguage(store, row.userId), `${name} didn’t finish reviewing this`, `「${name}」没有看完结果`);
        if (!quietly) this.#returned.add(task);
        this.tasks.handedOver(task, text, quietly);
      },
      changed: () => this.later(),
    });
    this.tasks = new Tasks({
      store: store.tasks,
      facts: (id) => this.#factsOf(id),
      changed: () => this.later(),
      // What the person did is done: that their apps were not told of it now must not fail it. The next look tells them.
      show: (userId) => contain("task", "sending tasks to the apps", () => this.show(userId), { user: userId }),
      // Finished: the follow-ups about it have nothing left to look for, and nobody looks after what it left running.
      ended: (id) => {
        store.disableTaskSchedules(id);
        this.handBacks.clear(id);
        this.stopWork?.(id);
        host.listChanged?.();
      },
      reopened: () => host.listChanged?.(),
      mergedPr: (id) => store.prs.merged(id)?.number,
      wrote: (id, waits) => this.handBacks.wrote(id, waits),
    });
    badge?.countBlockedTasks((userId) => this.blockedCount(userId));
    host.watchList((conversations) => this.listChanged(conversations));
    store.suggestions.onChange = () => this.later();
    // Stock is taken now, at the start: what happens first after it (a pull request merged, a turn that fails) is then
    // a change like any other, not the baseline.
    // The tasks stopped on each person are counted with it, so the first change after a start is synced to their phone.
    for (const userId of this.tasks.owners()) {
      const { tasks } = this.tasks.shown(userId);
      this.tasks.transitions(userId, tasks);
      this.#blocked.set(userId, blockedIn(tasks));
      badge?.onTasksChanged(userId, yoursIn(tasks));
    }
    // Time alone changes what a card shows (a park whose time came, a finished one leaving the list) and what the server
    // tidies up (a day, a week gone by): looked at every hour, whether or not anything happened, and when a park ends.
    this.#clock = setInterval(() => this.later(), 3_600_000);
    this.#clock.unref();
  }

  /**
   * A conversation started, stopped, was read, got a pull request or was archived. A session that starts a turn loses
   * the marks of its last stop here, when the turn begins and not when its message was taken in: a message queued
   * behind a running turn must not clear what that turn is about to conclude.
   */
  listChanged(conversations: readonly { readonly id: string; readonly kind: string; readonly running: boolean }[]): void {
    if (this.#stopped) return;
    for (const conversation of conversations) {
      if (conversation.kind !== "session") continue;
      const was = this.#running.has(conversation.id);
      if (conversation.running && !was) {
        this.#running.add(conversation.id);
        this.#ranSince.add(conversation.id);
        this.turnStarted(conversation.id);
      } else if (!conversation.running && was) {
        this.#running.delete(conversation.id);
      }
    }
    this.later();
  }

  /** A turn of a task's session began: what its last stop concluded no longer stands. */
  turnStarted(conversationId: string): void {
    this.#says.delete(conversationId);
    this.prs?.turnStarted(conversationId);
    this.handBacks.clear(conversationId);
    this.tasks.turnStarted(conversationId);
  }

  /** Messages of a conversation were stored: a session's own words among them are what its row shows while it is at work. */
  stored(row: { readonly id: string; readonly kind: Kind }, entries: readonly unknown[]): void {
    if (row.kind !== "session" || this.#stopped || !this.#host.isRunning(row.id)) return;
    const said = entries.map((entry) => extractPreview(entry)).findLast((preview) => preview?.role === "assistant");
    if (!said) return;
    this.#says.set(row.id, said.text);
    // Sessions talk as they work, and each look sends whole lists to every device: at most one of these in a while.
    this.#saidTimer ??= setTimeout(
      () => {
        this.#saidTimer = undefined;
        this.#saidLookAt = Date.now();
        this.later();
      },
      Math.max(0, this.#saidLookAt + SAID_EVERY_MS - Date.now()),
    ).unref();
  }

  /** A run of a session is over, however it ended. */
  settled(conversationId: string, run: Pick<SettledRun, "actors" | "fromSeq" | "aborted" | "exited">): void {
    const by = run.actors.some((actor) => actor.kind === "owner") ? "session_person" : "session";
    this.turnEnded(conversationId, by, run.fromSeq, run.aborted || run.exited);
  }

  /**
   * A turn of a session settled, its reply stored: the to-do line it ended on becomes its task's mark (`by`: whether
   * its person's own message drove the turn; `fromSeq`: where the turn began, so a turn cut before it said anything
   * does not bring back the line of the one before; `cut`: it was stopped, or its agent died).
   */
  turnEnded(conversationId: string, by: "session" | "session_person" = "session", fromSeq = 0, cut = false): void {
    // Also while the server drains: the turns it lets finish still say where they stopped (the store is open till the end).
    const runsAgain = this.#host.isRunning(conversationId);
    this.#says.delete(conversationId);
    // Closed in this very turn: what the turn went on to start is stopped with it.
    if (!runsAgain && this.tasks.finishedOf(conversationId)) this.stopWork?.(conversationId);
    const last = lastWordWithTodo(this.#store, conversationId, fromSeq, runsAgain);
    // A reply that broke off or failed concluded nothing: not on its to-do line (the apps do not show it either), nor
    // with what was read of it. One cut off after its reply still ended on that line, and on nothing more.
    const concluded = last && !last.error && !last.aborted ? last : undefined;
    const whole = concluded !== undefined && !cut;
    if (!whole) this.tasks.standingRead(conversationId, undefined);
    const row = this.#store.conversation(conversationId);
    const goesOn = whole && (runsAgain || (row !== undefined && this.commands?.awaited(row) === true));
    // Back where it stood: its person was told of that when it came to stand there.
    if (this.tasks.turnEnded(conversationId, concluded?.todo, by, goesOn)) this.#ranSince.delete(conversationId);
    // A queued message began the next turn before this one was seen to stop: it begins from what this one left.
    if (runsAgain) this.turnStarted(conversationId);
  }

  /** Whether nothing runs in a session, no command it left in the background either, and it waits for no answer. */
  atRest(row: ConversationRow): boolean {
    const { phase } = this.#factsOf(row.id);
    if (phase !== "idle" && phase !== "failed") return false;
    return this.#store.tasks.get(row.id)?.needsKind !== "input" && !this.commands?.list(row).some((job) => job.state === "running");
  }

  #factsOf(sessionId: string): SessionFacts {
    const row = this.#store.conversation(sessionId);
    const command = row && this.commands && waitedFor(this.commands, row, this.#host.isRunning(sessionId));
    const facts = sessionFactsOf(this.#store, this.#host, sessionId, command, this.handBacks.standing(sessionId));
    const says = facts.activity === "running" ? this.#says.get(sessionId) : undefined;
    return says ? { ...facts, says } : facts;
  }

  /**
   * Puts a finished session's folder away by the usual rules, once nothing runs in it (a turn, its setup). The local
   * branches of its merged pull requests go too, when GitHub just said that none of its is open.
   */
  #putAway(sessionId: string): void {
    if (this.#puttingAway.has(sessionId) || this.#host.isRunning(sessionId) || this.#factsOf(sessionId).phase === "running") return;
    this.#puttingAway.add(sessionId);
    void (this.prs?.look(sessionId) ?? Promise.resolve(false))
      .then(async (answered) => {
        // Taken up again, or being written in, while its pull requests were asked about or its process was let go: it stays.
        const still = () => Boolean(this.#store.tasks.get(sessionId)?.doneAt) && !hasDraft(this.#store, sessionId);
        const done = still() ? await this.#archive?.(sessionId, { still, deleteBranch: answered && this.#store.prs.standing(sessionId).merged }) : undefined;
        if (done) log.info("session", "put away", { conversation: sessionId, note: done.note });
        this.#puttingAway.delete(sessionId);
      })
      // Said once and left for a while: the look every hour tries again.
      .catch((error) => {
        log.error("session", "putting it away failed", { conversation: sessionId, error });
        setTimeout(() => this.#puttingAway.delete(sessionId), 3_000_000).unref();
      });
  }

  /**
   * Their person wrote into a conversation. A finished task is open again, one set aside is taken back; and the language
   * they wrote in is noted, as for every message of theirs.
   */
  personWrote(row: { readonly id: string; readonly kind: Kind; readonly userId: string }, message: string): void {
    if (row.kind === "session") {
      if (this.tasks.finishedOf(row.id)) this.tasks.takenUp(row.id);
      this.tasks.personWrote(row.id);
    }
    noteOwnMessage(this.#store, row.userId, row.kind, message);
  }

  /**
   * A follow-up came back (`text`: what it found, or that nothing came by its last day): when it is about one of its
   * person's tasks, that is written on the task (`Tasks.followUpCame`).
   */
  followUpCame(schedule: { readonly id: string; readonly userId: string }, text: string): void {
    const taskId = this.#store.scheduleTask(schedule.id);
    const task = taskId ? this.#store.tasks.get(taskId) : undefined;
    // A routine handed to another person keeps the id of a task that stayed with the one before.
    if (task?.userId === schedule.userId) this.tasks.followUpCame(task.id, text);
  }

  /** How many of a person's tasks are stopped on them now (`attention: "blocked"`): part of the app icon's count. */
  blockedCount(userId: string): number {
    return blockedIn(this.tasks.list(userId));
  }

  /** The same as of the last look, without looking again: when it moves, the look that saw it tells `watch`'s listeners. */
  blockedSeen(userId: string): number {
    return this.#blocked.get(userId) ?? 0;
  }

  /** An assistant was deleted: its tasks and what waited on its list go to their person's Gooko. */
  assistantGone(userId: string, list: string): void {
    this.tasks.moveList(userId, list, mainOf(userId));
    this.#store.suggestions.moveList(userId, list, mainOf(userId));
  }

  /** Looks soon (a burst of changes is one look). */
  later(): void {
    if (this.#timer || this.#stopped) return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      if (this.#stopped) return;
      contain("task", "keeping tasks in step", () => this.sync());
    }, 200);
    this.#timer.unref();
  }

  /**
   * Sends a person's apps their tasks and suggestions if a card changed: in every look, and at once after what they did
   * themselves, which must not wait for one. It tells the apps only. What to notify of is for the look to say (`sync`):
   * a session that stopped just now may not have handed its result to its assistant yet.
   */
  show(userId: string): readonly TaskView[] {
    const { changed, tasks } = this.tasks.shown(userId);
    // The app icon counts the tasks stopped on their person: a change in how many is synced to their phone.
    const blocked = blockedIn(tasks);
    const blockedBefore = this.#blocked.get(userId);
    this.#blocked.set(userId, blocked);
    if (blockedBefore !== undefined && blockedBefore !== blocked) this.#badge?.syncBadge(userId);
    // Suggestions past their time go here too (`waiting` lets them go), so the hourly look takes them off the apps.
    const suggestions = this.#store.suggestions.waiting(userId);
    // What a card shows of each (not when it was written: two writes can share a millisecond).
    const suggested = JSON.stringify(suggestions.map((s) => [s.id, s.list, s.title, s.why, s.noticed, s.plan, s.asked, s.projectId, s.sourceLink]));
    const suggestionsChanged = (this.#suggested.get(userId) ?? "[]") !== suggested;
    this.#suggested.set(userId, suggested);
    if (changed) this.#badge?.onTasksChanged(userId, yoursIn(tasks));
    if (changed || suggestionsChanged) this.#tell(userId, tasks, suggestions);
    return tasks;
  }

  /** The server is stopping: no more looks (the database may be closed by the time one would run). */
  stop(): void {
    this.#stopped = true;
    clearInterval(this.#clock);
    if (this.#parkTimer) clearTimeout(this.#parkTimer);
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
    if (this.#saidTimer) clearTimeout(this.#saidTimer);
  }

  /** One listener that throws does not keep the others, or the notifications after them, from happening. */
  #tell(userId: string, tasks: readonly TaskView[], suggestions: readonly SuggestionRow[]): void {
    for (const listener of [...this.#listeners]) {
      contain("task", "sending tasks to the apps", () => listener(userId, tasks, suggestions), { user: userId });
    }
  }

  /** Called with a person's tasks and waiting suggestions, whole, whenever something a card shows changed (the apps' lists). */
  watch(listener: (userId: string, tasks: readonly TaskView[], suggestions: readonly SuggestionRow[]) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Brings tasks up to date with their sessions and notifies what newly needs its person. */
  sync(): void {
    const now = Date.now();
    for (const userId of new Set([...this.tasks.owners(), ...this.#store.suggestions.owners()])) {
      for (const { id, autoDonePr } of this.#store.tasks.list(userId)) {
        const prs = this.#store.prs.merged(id);
        if (!prs || prs.number === autoDonePr) continue;
        // The turn that just ended may have opened another: the work goes on there.
        if (!this.prs?.sure(id)) this.prs?.want(id);
        else this.tasks.prMerged(id, prs.number, mergedNote(clientUiLanguage(this.#store, userId), prs), this.#store.tasks.followedUp(id));
      }
      // A week with nothing moving on a task that is ready finishes it for its person: silently, since finishing deletes
      // nothing and writing in it takes it up again. Any other is asked about instead.
      for (const { task, does } of weekOldTasks(this.#store, this.tasks, userId, now)) {
        if (does === "finish") this.tasks.close(task.id, DONE_BY_SERVER);
        else {
          const language = clientUiLanguage(this.#store, userId);
          const ask = task.waitingOn
            ? say(language, `A week without news: ${task.waitingOn}`, `一周没有动静：${task.waitingOn}`)
            : say(language, "A week without news. Is it done?", "一周没有动静，可以完成了吗？");
          this.tasks.weekWithoutNews(task.id, ask);
          // What its assistant made of its last result was told a week ago; this is new.
          this.handBacks.clear(task.id);
        }
      }
      const woke = this.#settleParks(userId);
      const tasks = this.show(userId);
      const moved = this.tasks.transitions(userId, tasks);
      // A session that ran and stopped where it had stopped before (it failed again, it asks again) shows no change
      // of state: said as one, since a turn went by.
      const again = tasks
        .filter((task) => this.#ranSince.has(task.id) && !this.#host.isRunning(task.id))
        .filter((task) => !moved.some((t) => t.task.id === task.id))
        .map((task): TaskTransition => ({ task, from: { attention: "running", reason: "running" } }));
      for (const task of tasks) if (!this.#host.isRunning(task.id)) this.#ranSince.delete(task.id);
      for (const transition of [...moved, ...again]) {
        // Set aside until a time that came while its session runs: told once it stops, when its park is ended; and
        // one whose park just ended is told that way (below), once.
        if (transition.task.parkedAt || woke.some((task) => task.id === transition.task.id)) continue;
        const event = taskNotification(this.#home, this.#store, transition, this.handBacks.over(transition.task.id), this.#returned.has(transition.task.id));
        // A session's task follows the person's switch for hearing from sessions (the one its questions obey).
        if (event?.conversationKind === "session" && loadPersonSettings(this.#home, userId).push.sessionAskUser === false) continue;
        if (event) this.#notify(event);
      }
      for (const task of tasks) this.#returned.delete(task.id);
      // Set aside until the same moment (most often a morning's nine o'clock), they come back as one notification. One
      // that is stopped on its person is told by itself: what it asks would be lost in a list of titles.
      const together: PushNotifyEvent[] = [];
      for (const task of woke) {
        const event = parkNotification(this.#home, this.#store, task);
        if (event.conversationKind === "session" && loadPersonSettings(this.#home, userId).push.sessionAskUser === false) continue;
        if (task.status.attention === "blocked") this.#notify(event);
        else together.push(event);
      }
      const [only] = together;
      if (only) this.#notify(together.length > 1 ? inboxEvent(userId, together) : only);
    }
    for (const session of cleanupCandidates(this.#store, now)) this.#putAway(session.id);
    this.#armParkTimer();
  }

  /**
   * Ends the parks of a person's open tasks that no longer hold, so
   * that what ends one is not undone later: one whose task needs its person now (a question, a failure it does not cover)
   * ends for good;
   * one whose time came ends, once its session is not running (it is told then, not while the session is at work).
   * Returns the tasks whose park's time came, to be told once.
   */
  #settleParks(userId: string): TaskView[] {
    const woke: TaskView[] = [];
    const now = Date.now();
    for (const row of this.#store.tasks.list(userId)) {
      if (!row.parkedAt) continue;
      const task = this.tasks.view(row);
      // Their own time for it came: it is theirs again, whoever has it.
      if (parkDue(task, now)) this.handBacks.clear(task.id);
      if (task.status.attention === "blocked") {
        const back = this.tasks.needsPerson(task.id);
        // Its time came, and it stands as it was set aside: that is told, not that it stopped.
        if (back && parkDue(task, now) && parkCovers(task, task.status)) woke.push(back);
        continue;
      }
      if (!parkDue(task, now)) continue;
      if (this.#host.isRunning(task.id) || this.#factsOf(task.id).phase === "running") continue;
      const back = this.tasks.parkTimeCame(task.id);
      if (back) woke.push(back);
    }
    return woke;
  }

  /**
   * Looks again when the soonest park ends (at most as far ahead as the hourly look). One whose time already came waits
   * on its session to stop, which is a look of its own.
   */
  #armParkTimer(): void {
    if (this.#stopped) return;
    const at = this.tasks.soonestParkEnd(Date.now());
    if (at === this.#parkTimerAt) return;
    if (this.#parkTimer) clearTimeout(this.#parkTimer);
    this.#parkTimer = undefined;
    this.#parkTimerAt = at;
    if (at === undefined) return;
    this.#parkTimer = setTimeout(
      () => {
        this.#parkTimer = undefined;
        this.#parkTimerAt = undefined;
        this.later();
      },
      Math.min(Math.max(0, at - Date.now()) + 50, 3_600_000),
    );
    this.#parkTimer.unref();
  }
}
