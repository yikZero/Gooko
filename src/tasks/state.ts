// Where a task stands for its person: the one place it is listed in
// (`attention`) and why (`reason`). Nobody sets it: it is worked out, when read, from the facts of its session (running,
// stopped on a question, failed, idle), the marks of its last stop (needs the person, ready to close), whether it is set
// aside (parked) and the time. A session's to-do line is one of those marks: it is written as "needs the person, to look
// at" when the turn ends (src/tasks/tasks.ts turnEnded), so whoever writes after it replaces it like any other. The
// order in `attentionOf` is the whole rule: the first row that holds wins. The apps only draw the result.

import type { JobWait } from "../jobs/wait.ts";
import type { RowMark, TaskActivity, TaskAttention, TaskReason } from "../protocol.ts";
import { rowMark } from "../shared/task-view.ts";

export type SessionPhase = "running" | "asking" | "failed" | "idle" | "none";

/** What the server knows about a task's session, reduced to one phase and what a card shows beside it. */
export interface SessionFacts {
  readonly phase: SessionPhase;
  /** `running`: what keeps it busy. */
  readonly activity?: "running" | "queued" | "preparing" | "jobs";
  /** `jobs`: the command it waits for. */
  readonly waitsFor?: JobWait;
  /** At work: what it last said in this turn. */
  readonly says?: string;
  /** `asking`: the first question of its card. */
  readonly question?: string;
  /** `failed`: what went wrong. */
  readonly error?: string;
  /** A reply its person has not looked at. */
  readonly unread?: boolean;
  /** Its pull request's checks are still running. */
  readonly checksPending?: boolean;
  /** Its pull request is open for review, and not merged. */
  readonly prOpen?: boolean;
  /** A follow-up about it still looks for something, and when next (none: it looks now). */
  readonly followUp?: { readonly next?: number };
  /** What stands in the way of merging its pull request (checks that failed, a conflict), where nobody else sees to it, */
  readonly checksFailed?: string;
  /** or where its session is about to be told. */
  readonly checksToFix?: string;
  /** Stopped, and its result is its assistant's to look at (src/tasks/hand-backs.ts). */
  readonly handedBack?: HandedBack;
}

/** `checks`: the assistant gets it once its pull request's checks have a result. `looking`: it is in a turn about it now. */
export type HandedBack = "checks" | "waits" | "looking";

/** The facts of one session, before they are reduced. */
export interface SessionSignals {
  readonly exists: boolean;
  readonly running: boolean;
  readonly queued?: boolean;
  readonly preparing?: boolean;
  readonly setupFailed?: boolean;
  /** The background command it waits for, at rest or in its turn (src/jobs/wait.ts `waitedFor`). */
  readonly waitsFor?: JobWait;
  /** The last turn ended in an error, or was cut off. */
  readonly lastError?: string;
  /** Questions of an `ask_user` card nobody answered yet. */
  readonly pendingQuestions?: readonly string[];
  readonly unread?: boolean;
  readonly checksPending?: boolean;
  readonly prOpen?: boolean;
  readonly followUp?: { readonly next?: number };
  readonly checksFailed?: string;
  readonly checksToFix?: string;
  readonly handedBack?: HandedBack;
}

/**
 * One phase for a session. A question counts only while the session is not running: once its person answered and it
 * runs again, its card may not be closed yet.
 */
export function sessionFacts(s: SessionSignals): SessionFacts {
  if (!s.exists) return { phase: "none" };
  const notes = {
    ...(s.unread ? { unread: true } : {}),
    ...(s.checksPending ? { checksPending: true } : {}),
    ...(s.prOpen ? { prOpen: true } : {}),
    ...(s.followUp ? { followUp: s.followUp } : {}),
    ...(s.checksFailed ? { checksFailed: s.checksFailed } : {}),
    ...(s.checksToFix ? { checksToFix: s.checksToFix } : {}),
    ...(s.handedBack ? { handedBack: s.handedBack } : {}),
  };
  const waits = s.waitsFor && ({ phase: "running", activity: "jobs", waitsFor: s.waitsFor } as const);
  if (s.running) return waits ?? { phase: "running", activity: "running" };
  if (s.queued) return { phase: "running", activity: "queued" };
  if (s.preparing) return { phase: "running", activity: "preparing" };
  if (waits) return waits;
  if (s.pendingQuestions?.length) return { phase: "asking", question: s.pendingQuestions[0]!, ...notes };
  if (s.setupFailed || s.lastError) return { phase: "failed", error: s.lastError ?? "setup failed", ...notes };
  return { phase: "idle", ...notes };
}

/** `done_by` of a task the server finished by itself (a week nobody touched it); `TaskInfo.auto` says so. */
export const DONE_BY_SERVER = "auto";

/** The marks of a task that where it stands depends on. */
export interface TaskMarks {
  readonly doneAt?: number | null;
  readonly needsKind?: "input" | "review" | null;
  readonly needsText?: string | null;
  readonly proposedDone?: boolean;
  readonly doneNote?: string | null;
  readonly waitingOn?: string | null;
  /** Set aside since (none: not set aside), */
  readonly parkedAt?: number | null;
  /** until, */
  readonly parkUntil?: number | null;
  /** with this one line. */
  readonly parkNote?: string | null;
  /** What it was stopped on when it was set aside: the park covers that too, and nothing that stops it later. */
  readonly parkOver?: string | null;
  /** Its park's time came with nothing else on it for its person: back on their list until they act on it. */
  readonly wokeAt?: number | null;
}

export interface TaskStatus {
  readonly attention: TaskAttention;
  readonly reason: TaskReason;
  /** The one line its row shows for its reason: the question, what went wrong, the to-do, the result, the park's note, the command it waits for, what a running one last said it is doing. */
  readonly line?: string;
  /** `running`: what keeps it busy. `idle`: what the server sees it wait for (`waitsFor`). */
  readonly activity?: TaskActivity;
  /** `watching`: when its follow-up looks next. */
  readonly nextCheck?: number;
  /** `jobs`: since when the command it waits for runs. */
  readonly since?: number;
  readonly mark?: RowMark;
  /** Only on the list: its person is not notified of it. */
  readonly silent?: boolean;
}

/** Set aside and still so at `now`: a park whose time came no longer holds, whether or not that was written down yet. */
export const parkHolds = (task: Pick<TaskMarks, "parkedAt" | "parkUntil">, now: number): boolean => Boolean(task.parkedAt) && (task.parkUntil ?? 0) > now;

/** Set aside until a time that came (src/tasks/watch.ts ends it, and tells its person, once its session is not running). */
export const parkDue = (task: Pick<TaskMarks, "parkedAt" | "parkUntil">, now: number): boolean => Boolean(task.parkedAt) && !parkHolds(task, now);

const withLine = (line: string | null | undefined) => (line ? { line } : {});

/** What a task is stopped on, if its person has to act before it goes on: a question, a failure. */
function stoppedOn(task: TaskMarks, facts: SessionFacts): TaskStatus | undefined {
  if (facts.phase === "asking") return { attention: "blocked", reason: "question", ...withLine(facts.question) };
  if (task.needsKind === "input") return { attention: "blocked", reason: "question", ...withLine(task.needsText) };
  if (facts.phase === "failed") return { attention: "blocked", reason: "failed", ...withLine(facts.error) };
  return undefined;
}

/** `TaskMarks.parkOver` of a task set aside as it stands. */
export const parkedOver = ({ attention, line }: TaskStatus): string | null => (attention === "blocked" ? (line ?? "") : null);

/** Whether its park covers what it is stopped on: that stands as it did when the person set it aside. */
export const parkCovers = (task: TaskMarks, stopped: TaskStatus): boolean => task.parkOver === parkedOver(stopped);

/** Whether its assistant has it: not while it asks its person something, nor once the time came they wanted it back. */
const isHandedBack = (task: TaskMarks, facts: SessionFacts, now: number): boolean =>
  facts.handedBack !== undefined && stoppedOn(task, facts)?.reason !== "question" && !task.wokeAt && !parkDue(task, now);

/** Where a task stands at `now` (`placeOf`), and the mark of its row. */
export function attentionOf(task: TaskMarks, facts: SessionFacts, now: number): TaskStatus {
  const place = placeOf(task, facts, now);
  const { attention } = place;
  if (attention === "done" || attention === "parked") return place;
  // One that is its person's turn says so in the inbox; its mark is only whether they have opened its reply, or it runs.
  // With its assistant it runs while that is in a turn about it, and its reply is the assistant's to read.
  const handed = isHandedBack(task, facts, now) ? facts.handedBack : undefined;
  const running = facts.phase === "running" || handed === "looking";
  const mark = rowMark({ needs: attention === "blocked", running, unread: facts.unread && !handed });
  return mark ? { ...place, mark } : place;
}

/**
 * The first row that holds. done; blocked (a question waits on its person, or it
 * failed), unless they set it aside as it was; parked; with its assistant, whatever it stopped on but a question (running,
 * or quiet while its checks run); yours (a check that failed or a conflict, a to-do, ready to finish, a park whose time came); running;
 * news (a reply nobody read); quiet. Its pull request's checks are GitHub at work, not the assistant:
 * they keep nothing running and hide no reply, a quiet task only says it waits.
 */
function placeOf(task: TaskMarks, facts: SessionFacts, now: number): TaskStatus {
  if (task.doneAt) return { attention: "done", reason: "done", ...withLine(task.doneNote) };
  const handed = isHandedBack(task, facts, now);
  const stopped = handed ? undefined : stoppedOn(task, facts);
  const aside = parkHolds(task, now);
  if (stopped && !(aside && parkCovers(task, stopped))) return stopped;
  // Set aside with a to-do on it, or stopped: that stays, and comes back with it.
  const todo = task.needsKind === "review";
  if (aside) return { attention: "parked", reason: "parked", ...withLine(stopped?.line ?? (todo ? task.needsText : undefined)) };
  if (handed)
    return facts.handedBack === "checks"
      ? { attention: "quiet", reason: "idle", activity: "checks" }
      : { attention: "running", reason: "running", activity: "handing_back" };
  // What the work ended on was said before the check failed.
  if (facts.checksFailed && facts.phase === "idle") return { attention: "yours", reason: "todo", line: facts.checksFailed, ...(todo ? {} : { silent: true }) };
  if (todo) return { attention: "yours", reason: "todo", ...withLine(task.needsText) };
  if (task.proposedDone) return { attention: "yours", reason: "ready", ...withLine(task.doneNote) };
  if (task.wokeAt || parkDue(task, now)) return { attention: "yours", reason: "woke", ...withLine(task.parkNote) };
  if (facts.phase === "running") {
    const { waitsFor: command, says } = facts;
    return {
      attention: "running",
      reason: "running",
      activity: facts.activity ?? "running",
      ...(command ? { line: command.description, since: command.startedAt } : withLine(says)),
    };
  }
  if (facts.unread) return { attention: "news", reason: "reply", ...withLine(task.waitingOn) };
  if (facts.checksToFix && !facts.followUp) return { attention: "quiet", reason: "idle", line: facts.checksToFix };
  return { attention: "quiet", reason: "idle", ...withLine(task.waitingOn), ...waitsFor(facts) };
}

/** What a quiet task waits for as far as the server sees by itself: a follow-up's news, its pull request's checks, its merge. */
function waitsFor({ followUp, checksPending, prOpen }: SessionFacts): Pick<TaskStatus, "activity" | "nextCheck"> {
  if (followUp) return { activity: "watching", ...(followUp.next ? { nextCheck: followUp.next } : {}) };
  return checksPending ? { activity: "checks" } : prOpen ? { activity: "pr" } : {};
}
