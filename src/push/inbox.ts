// Several tasks that come back to their person at the same moment (parks that end at nine) are told as one notice, which
// opens the inbox: "3 tasks: time’s up", with their titles. It stands where a conversation's notice does, under
// `INBOX_ID`, and names the tasks still to be looked at: one that was read, finished or set aside again leaves it
// (`InboxNotice.now`), and a phone that shows more than are left is corrected without a sound (`isBehind`).
import type { ClientLanguage } from "../client-errors.ts";
import { say } from "../local-text.ts";
import { clientUiLanguage } from "../reply-language.ts";
import { INBOX_ID } from "../shared/conversation-ids.ts";
import type { Store } from "../store.ts";
import type { Notice, NoticeTask, PushLedger } from "./ledger.ts";
import { type ClientPresenceSnapshot, type PushNotifyEvent, seen } from "./routing.ts";

/** What the notice says of the tasks left in it; of a single one, what its own would have said. */
function inboxWords(tasks: readonly NoticeTask[], language: ClientLanguage | undefined): { readonly title: string; readonly body: string } {
  const [only] = tasks;
  if (only && tasks.length === 1) return { title: only.title, body: only.body };
  return {
    title: say(language, `${tasks.length} tasks: time’s up`, `${tasks.length} 个任务到时间了`),
    body: tasks.map((task) => task.title).join(say(language, ", ", "、")),
  };
}

/** One event for the tasks of one person whose own events (`parkNotification`) came at the same moment. */
export function inboxEvent(userId: string, events: readonly PushNotifyEvent[], language: ClientLanguage | undefined): PushNotifyEvent {
  const tasks = events.map(({ conversationId, title, body }) => ({ id: conversationId, title, body }));
  return { userId, conversationId: INBOX_ID, conversationKind: "session", senderId: "inbox", kind: "reply", ...inboxWords(tasks, language), tasks };
}

/** Keeps the inbox's notice to the tasks still to be looked at. */
export class InboxNotice {
  readonly #store: Store;
  readonly #ledger: PushLedger;
  /** Whether a task still waits on its person (src/tasks/watch.ts). */
  waits: (taskId: string) => boolean = () => true;

  constructor(store: Store, ledger: PushLedger) {
    this.#store = store;
    this.#ledger = ledger;
  }

  /** With the words for the tasks it names; any other notice as it is. */
  worded(notice: Notice): Notice {
    if (!notice.tasks) return notice;
    return { ...notice, words: { ...notice.words, ...inboxWords(notice.tasks, clientUiLanguage(this.#store, notice.userId)) } };
  }

  /**
   * The notice as it stands, any but the inbox's unchanged: without the tasks that were seen, that no longer wait on
   * their person, or that have something new of their own to tell since. None is left once the inbox is on screen.
   */
  now(notice: Notice, devices: readonly ClientPresenceSnapshot[]): Notice {
    if (!notice.tasks) return notice;
    const { userId, tasks } = notice;
    const inboxSeen = seen({ status: "active", unread: false }, devices, INBOX_ID);
    const left = inboxSeen ? [] : tasks.filter(({ id }) => !this.#ledger.get(userId, id) && this.waits(id) && !seen(this.#store.conversation(id), devices, id));
    return left.length === tasks.length ? notice : this.#keep(notice, left);
  }

  /** A task's session was read: it leaves the notice. Whether it was in it. */
  read(userId: string, taskId: string): boolean {
    const notice = this.#ledger.get(userId, INBOX_ID);
    const left = notice?.tasks?.filter((task) => task.id !== taskId);
    if (!notice || !left || left.length === notice.tasks?.length) return false;
    this.#keep(notice, left);
    return true;
  }

  #keep(notice: Notice, tasks: readonly NoticeTask[]): Notice {
    const next = this.worded({ ...notice, tasks });
    this.#ledger.put(next);
    return next;
  }
}
