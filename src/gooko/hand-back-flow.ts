// A task's result on its way to the assistant that handed it out, wired: when the session stops, when its pull request's
// checks were read, when the assistant's turn ends. The rules are in src/tasks/hand-backs.ts.
import { contain } from "../contain.ts";
import type { SettledRun } from "../conversations.ts";
import type { GookoHome } from "../home.ts";
import { log } from "../log.ts";
import type { fetchPrChecks } from "../projects/pr-checks.ts";
import { ChecksWatch } from "../sessions/checks-watch.ts";
import { sessionWorktreeList } from "../sessions/lifecycle.ts";
import type { PrFollower } from "../sessions/pr-follow.ts";
import type { PrLook } from "../sessions/pr-look.ts";
import type { ConversationRow, NotePriority, Store } from "../store.ts";
import type { HandBack } from "../tasks/hand-backs.ts";
import type { TaskWatch } from "../tasks/watch.ts";
import { lastAssistantFromEntries } from "./helpers.ts";

interface HandBackFlowDeps {
  readonly home: GookoHome;
  readonly store: Store;
  readonly tasks: TaskWatch;
  readonly look: Pick<PrLook, "look" | "surely">;
  readonly follower: Pick<PrFollower, "takeUp">;
  readonly fetch?: typeof fetchPrChecks;
  readonly draining: () => boolean;
  /** Hands an assistant the result of `task` that waits for it, with the others handed out in the same turn. */
  readonly wake: (assistant: string, task: string) => void;
  readonly noteTo: (assistant: string, task: string, text: string, options: { readonly wake: boolean; readonly priority: NotePriority }) => void;
}

export class HandBackFlow {
  readonly #deps: HandBackFlowDeps;
  readonly #checks: ChecksWatch;
  /** Sessions that take up what is on their pull request while their assistant waits, with the notes of what they had done: out of date now. */
  readonly #fixing = new Map<string, { readonly row: HandBack; readonly notes: readonly number[] }>();

  constructor(deps: HandBackFlowDeps) {
    this.#deps = deps;
    const { home, store, tasks, look } = deps;
    this.#checks = new ChecksWatch({
      home,
      store,
      look,
      takeUp: (task) => deps.follower.takeUp(task),
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
      handBacks: tasks.handBacks,
      sync: () => contain("task", "keeping tasks in step", () => tasks.sync()),
    });
    tasks.wakes = {
      wake: deps.wake,
      tell: (assistant, task) => {
        const title = store.conversation(task)?.title ?? task;
        const text = `Session "${title}" (${task}): its work is as you last read it. About its pull request's checks:`;
        deps.noteTo(assistant, task, text, { wake: true, priority: "action" });
      },
    };
  }

  start(): void {
    this.#checks.start();
  }

  /** Reads what runs, and lets go of what waited too long (every minute). */
  tick(): Promise<void> {
    return this.#checks.tick();
  }

  stop(): void {
    this.#checks.stop();
  }

  /** The tasks an assistant is not to be woken for yet. */
  held(assistant: string): string[] {
    const { store, tasks } = this.#deps;
    const fixing = [...this.#fixing.keys()].filter((id) => store.conversation(id)?.ownerConversation === assistant);
    return [...tasks.handBacks.waiting(assistant), ...fixing];
  }

  /** The result of a session's run is its assistant's to look at. `holds`: with that of its pull request's checks, if some run. */
  handBack(row: ConversationRow, holds: boolean): void {
    const { store, tasks, draining } = this.#deps;
    const task = store.tasks.get(row.id);
    // One without a branch of its own or a pull request has no checks to wait for.
    const looks = holds && (sessionWorktreeList(row).length > 0 || store.prs.standing(row.id).open);
    tasks.handBacks.hand(row.id, row.ownerConversation, task?.needsKind === "review" ? task.needsText : null, looks);
    if (looks && !draining()) void this.#checks.handed(row.id);
  }

  /** It is not (any more), or the session is gone. */
  keep(id: string): void {
    this.#fixing.delete(id);
    this.#deps.tasks.handBacks.clear(id);
  }

  /** A session's run ended. */
  sessionEnded(id: string): void {
    this.#fixing.delete(id);
  }

  /**
   * A session takes up what is on its pull request (or that did not begin: `taken` false). While its assistant waits
   * for that, the run is part of the work it handed out, and reports back; what it reported before wakes nobody.
   */
  fixes(id: string, taken: boolean): void {
    const { store, tasks } = this.#deps;
    if (taken) {
      const row = tasks.handBacks.held(id);
      if (!row) return;
      const waiting = store.claimNotes(row.assistant, undefined, false).filter((note) => note.subject === id && note.priority === "action");
      const notes = waiting.map((note) => note.id);
      this.#fixing.set(id, { row, notes });
      // Written down too: after a restart it still wakes nobody.
      store.setNotePriority(notes, "info");
      store.setFollowUp(id, true);
      return;
    }
    const before = this.#fixing.get(id);
    if (!before) return;
    this.#fixing.delete(id);
    store.setNotePriority(before.notes, "action");
    store.setFollowUp(id, false);
    // Its turn may have begun, which took the task off its assistant.
    tasks.handBacks.restore(before.row);
    if (before.row.until === null && before.notes.length) this.#deps.wake(before.row.assistant, id);
  }

  /** An assistant's turn ended: the tasks it looked at go on to their person, unless it said otherwise. */
  async assistantEnded(row: ConversationRow, run: SettledRun, byPerson: boolean): Promise<void> {
    const { store, tasks, draining } = this.#deps;
    try {
      const failed = run.aborted || run.exited || Boolean(lastAssistantFromEntries(store.entries(row.id, 30), run.fromSeq)?.error);
      const how = byPerson ? "stopped" : failed ? "failed" : "done";
      const looked = tasks.handBacks.looked(row.id);
      // No more requests while the server stops.
      if (draining()) tasks.handBacks.turnEnded(looked, how);
      else await this.#checks.assistantEnded(row.id, looked, how);
    } catch (error) {
      log.error("task", "handing tasks on failed", { conversation: row.id, error });
    }
  }
}
