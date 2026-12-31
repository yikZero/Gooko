// What the server tidies up by itself: a task said to be ready that nothing moved on for a week is finished for its
// person (finishing deletes nothing, and writing in it takes it up again), any other quiet one is asked about, and a
// finished task's folder is put away a day after it was done with. Its conversation stays, and so do a folder with uncommitted changes and a branch that was not merged
// (src/sessions/revive.ts makes the folder again). The rules are pure functions here; src/tasks/watch.ts acts on them.

import type { ConversationRow, Store } from "../store.ts";
import type { TaskStatus } from "./state.ts";
import type { TaskRow } from "./store.ts";
import type { Tasks, TaskView } from "./tasks.ts";

const DAY = 86_400_000;
/** A task nothing moved on for this long is finished by the server, or asked about. */
export const WEEK_OLD_MS = 7 * DAY;
/** A finished task's folder stays this long after its end and its last word, to go on in it as it is. */
export const FOLDER_KEEP_MS = DAY;

/** When anyone last wrote in a session (its person, its assistant, itself): its newest entry, or when it was made. */
const sessionLastActivity = (row: Pick<ConversationRow, "lastActivityAt" | "createdAt">): number => row.lastActivityAt ?? row.createdAt;

/** What auto-completing a task looks at beyond the task's own marks. */
export interface AutoDoneSession {
  /** One of its pull requests waits on review or merge. */
  readonly prOpen: boolean;
  /** A follow-up about it still looks for something. */
  readonly followedUp?: boolean;
  /** When anyone last wrote in it. */
  readonly lastActivity?: number;
}

/** When something last moved on a task: its marks (`updatedAt`, which taking it up again also bumps) or what is said in it. */
export const lastMoved = (task: Pick<TaskRow, "updatedAt">, session: Pick<AutoDoneSession, "lastActivity">): number =>
  Math.max(task.updatedAt, session.lastActivity ?? 0);

/**
 * What the server does with an open task nothing moved on for a week: `finish` the one said to be ready, or `ask` its
 * person about the one whose work waits on someone, or that stopped without a word on why: that may be a decision they
 * still owe, and finishing it would take it out of their sight. Only one standing at quiet or ready to finish (never one
 * set aside, with a to-do, back from a park, stopped on its person, or running), and none a follow-up still looks after.
 * One that waits on someone is asked about even with a reply nobody read: its person may have read the result in their
 * assistant's words. Any other with a pull request open is left alone: the pull request says what it waits on.
 */
export function weekOld(
  task: Pick<TaskRow, "doneAt" | "updatedAt" | "waitingOn"> & { readonly status: Pick<TaskStatus, "attention" | "reason"> },
  session: AutoDoneSession,
  now: number,
): "finish" | "ask" | undefined {
  if (task.doneAt || session.followedUp || now - lastMoved(task, session) < WEEK_OLD_MS) return undefined;
  const { attention, reason } = task.status;
  if (attention === "news") return task.waitingOn ? "ask" : undefined;
  if (attention !== "quiet" && !(attention === "yours" && reason === "ready")) return undefined;
  if (task.waitingOn) return "ask";
  if (session.prOpen) return undefined;
  return reason === "ready" ? "finish" : "ask";
}

/** Whether a finished task's folder is put away now. Whether it can be (nothing runs in it) is the caller's to wait for. */
export const folderCleanup = (task: { readonly doneAt: number | null; readonly lastActivity: number }, now: number): boolean =>
  task.doneAt !== null && now - Math.max(task.doneAt, task.lastActivity) >= FOLDER_KEEP_MS;

/** A person's tasks nothing moved on for a week, and what the server does with each now. */
export function weekOldTasks(store: Store, tasks: Tasks, userId: string, now: number): { task: TaskView; does: "finish" | "ask" }[] {
  return store.tasks.list(userId).flatMap((row) => {
    const session = store.conversation(row.id);
    if (!session) return [];
    const lastActivity = sessionLastActivity(session);
    // Most moved within the week: where each of those stands need not be worked out.
    if (now - lastMoved(row, { lastActivity }) < WEEK_OLD_MS) return [];
    const task = tasks.view(row);
    const does = weekOld(task, { prOpen: store.prs.standing(task.id).open, followedUp: store.tasks.followedUp(task.id), lastActivity }, now);
    return does ? [{ task, does }] : [];
  });
}

/** Whether something unsent is written in a conversation: putting its folder away would take that with it. */
export const hasDraft = (store: Store, id: string, now?: number): boolean =>
  Object.hasOwn(
    store.listDrafts(now, (one) => one === id),
    id,
  );

/** The finished sessions (everyone's) whose folder the server would put away now. */
export function cleanupCandidates(store: Store, now: number): ConversationRow[] {
  return store
    .listActiveConversations()
    .filter((session) => session.kind === "session" && folderCleanup({ doneAt: session.doneAt, lastActivity: sessionLastActivity(session) }, now))
    .filter((session) => !hasDraft(store, session.id, now));
}
