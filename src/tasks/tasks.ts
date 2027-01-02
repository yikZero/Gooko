// Tasks: every session is one, with where it stands worked out from the session's facts, a few marks and its park. This is
// everything that writes a task's side of a session; who may call it (the bridge tools, the apps' requests, the hooks
// around a session's turns) is decided by its callers.
//
// The marks that say why work stopped (needs the person, ready to close, waits on someone) are the conclusion of the last
// stop. A new turn of the task's session clears them, and whoever stops next says again where it stands; writing one
// clears the ones it contradicts. A session's to-do line is written as one of them when its turn ends.
// A park ("Later") is its person's alone, and always until a time: that time, they themselves, or something that needs
// them ends it. An assistant sets one only on their word.

import type { TaskAttention, TaskReason } from "../protocol.ts";
import { cutLine } from "../shared/message-format.ts";
import { STANDS_AS_BEFORE, type StoodBefore, type TaskReading, type TaskStanding } from "../shared/task-standing.ts";
import type { SessionFacts, TaskStatus } from "./state.ts";
import { attentionOf, DONE_BY_SERVER, parkDue, parkedOver, parkHolds } from "./state.ts";
import type { TaskPatch, TaskResource, TaskRow, TaskStore } from "./store.ts";

/** Finished tasks are still sent with the open ones this long (an assistant reads them to not start one again). */
export const DONE_VISIBLE_MS = 3 * 24 * 3600_000;
const TITLE_MAX = 120;
const SUMMARY_MAX = 600;
const NOTE_MAX = 280;
export const RESOURCES_MAX = 5;
/** A summary written this long before its turn ended is the last word on where the work stands; an older one may be behind what was read. */
const OWN_SUMMARY_MS = 5 * 60_000;

/** A task as it is read: its row and where it stands. */
export interface TaskView extends TaskRow {
  readonly status: TaskStatus;
}

/** Where a task stood, as a change of it is told. */
export interface TaskPlace {
  readonly attention: TaskAttention;
  readonly reason: TaskReason;
}

/** A task whose place changed since it was last looked at. */
export interface TaskTransition {
  readonly task: TaskView;
  readonly from?: TaskPlace;
  /** Its person moved it themselves (set it aside, took it back, finished it): nothing to tell them. */
  readonly byPerson?: boolean;
  /** What moved it told its person already (a follow-up's own note): nothing more to tell them. */
  readonly told?: boolean;
}

/** The marks an assistant or a task's session may write. `null` clears one. */
export interface TaskMarksInput {
  /** Who or what the work waits on, or why it is stuck: the line its row shows while nothing else is up. `null` takes it off. */
  readonly waitingOn?: string | null;
  readonly needsKind?: "input" | "review" | null;
  readonly needsText?: string | null;
  readonly proposedDone?: boolean;
  readonly doneNote?: string | null;
}

export interface TaskFieldsInput extends TaskMarksInput {
  readonly title?: string;
  readonly summary?: string;
  readonly resources?: readonly TaskResource[];
  readonly list?: string;
  /** Where it was found (src/tasks/source-key.ts). */
  readonly sourceKey?: string;
  readonly sourceLink?: string;
}

export interface TasksDeps {
  readonly store: TaskStore;
  /** What the server knows about a session now (src/tasks/state.ts); `none` for one that is gone or archived. */
  readonly facts: (sessionId: string) => SessionFacts;
  readonly now?: () => number;
  /** A task was written: whoever keeps the apps and notifications in step looks again. */
  readonly changed?: () => void;
  /** Sends a person's apps their tasks and suggestions now (`TaskWatch.show`). */
  readonly show?: (userId: string) => void;
  /** A task was finished: what goes on for it (its commands, its follow-ups, its pull requests) stops. */
  readonly ended?: (id: string) => void;
  /** A finished task was opened again. */
  readonly reopened?: () => void;
  /** An assistant wrote on the task where it stands (`waits`: only what it waits on), or the server did for its person. */
  readonly wrote?: (id: string, waits: boolean) => void;
  /** The merged pull request that would finish the task now, if one would (src/tasks/prs.ts). */
  readonly mergedPr?: (id: string) => number | undefined;
}

/** Every mark that says why work stopped, off: the ones its assistant, its session and the server write. */
const MARKS_OFF = { needsKind: null, needsText: null, proposedDone: false, doneNote: null, waitingOn: null, markedBy: null } satisfies TaskPatch;
/** Whether a mark says why its work stopped. */
const saysWhy = (task: Pick<TaskRow, "needsKind" | "proposedDone" | "waitingOn">): boolean => Boolean(task.needsKind || task.proposedDone || task.waitingOn);
/** A park off: nobody set it aside, and nothing came back from one. */
const PARK_OFF = { parkedAt: null, parkUntil: null, parkNote: null, parkOver: null, wokeAt: null } satisfies TaskPatch;

/** How a task stands by what was said of it: its marks and its park. */
type Stood = Pick<TaskRow, keyof typeof MARKS_OFF | keyof typeof PARK_OFF>;
const stoodOf = (task: TaskRow): Stood => {
  const { needsKind, needsText, proposedDone, doneNote, waitingOn, markedBy, parkedAt, parkUntil, parkNote, parkOver, wokeAt } = task;
  return { needsKind, needsText, proposedDone, doneNote, waitingOn, markedBy, parkedAt, parkUntil, parkNote, parkOver, wokeAt };
};

/** A standing as the mark that says it. */
const marksOf = ({ stands, line }: TaskStanding): TaskMarksInput =>
  stands === "person" ? { needsKind: "review", needsText: line } : stands === "others" ? { waitingOn: line } : { proposedDone: true, doneNote: line };

/** The other way round: how a task stood, for the reading of its next closing message. */
const standingOf = (stood: Stood): StoodBefore => {
  const [stands, line] = stood.needsKind
    ? (["person", stood.needsText] as const)
    : stood.waitingOn
      ? (["others", stood.waitingOn] as const)
      : stood.proposedDone
        ? (["done", stood.doneNote] as const)
        : (["aside", stood.parkNote] as const);
  return { stands, ...(line ? { line } : {}) };
};

export const titleKey = (title: string) => title.toLowerCase().replace(/\s+/g, " ").trim();

export class Tasks {
  readonly #store: TaskStore;
  readonly #facts: TasksDeps["facts"];
  readonly #now: () => number;
  readonly #changed: () => void;
  readonly #ended: (id: string) => void;
  readonly #reopened: () => void;
  readonly #mergedPr: (id: string) => number | undefined;
  readonly #wrote: (id: string, waits: boolean) => void;
  /** After what a person did to a task or a suggestion themselves: their apps have it before the answer, not at the next look. */
  readonly show: (userId: string) => void;
  /** What a card shows of each of a person's tasks, as last looked at (`shown`). */
  readonly #shown = new Map<string, Map<string, string>>();
  /** Where each of a person's tasks stood when last looked at (`transitions`). */
  readonly #places = new Map<string, Map<string, TaskPlace>>();
  /** Tasks their person moved since the last look (`transitions`): the change is theirs, not news to them. */
  readonly #movedByPerson = new Set<string>();
  /** What the closing message of a turn that is about to end was read to say (`standingRead`), until the turn has ended. */
  readonly #read = new Map<string, TaskReading>();
  /** When a task's summary was last written in the turn it is in. */
  readonly #summarizedAt = new Map<string, number>();
  /**
   * How a task stood before the turn it is in, until that has ended: put back when the turn only answered something on
   * the side. In memory, like the reading that decides it: a turn that a restart cut in two ends without it.
   */
  readonly #before = new Map<string, Stood>();
  /** The same for the turn to come, where something changed the task before it began: a message, a turn that goes on in the next. */
  readonly #carried = new Map<string, Stood>();
  /** Tasks moved since the last look by something that told their person itself (`transitions`). */
  readonly #told = new Set<string>();

  constructor(deps: TasksDeps) {
    this.#store = deps.store;
    this.#facts = deps.facts;
    this.#now = deps.now ?? Date.now;
    this.#changed = deps.changed ?? (() => undefined);
    this.show = deps.show ?? (() => undefined);
    this.#ended = deps.ended ?? (() => undefined);
    this.#reopened = deps.reopened ?? (() => undefined);
    this.#mergedPr = deps.mergedPr ?? (() => undefined);
    this.#wrote = deps.wrote ?? (() => undefined);
  }

  view(row: TaskRow): TaskView {
    return { ...row, status: attentionOf(row, row.doneAt ? { phase: "none" } : this.#facts(row.id), this.#now()) };
  }

  get(id: string): TaskView | undefined {
    const row = this.#store.get(id);
    return row ? this.view(row) : undefined;
  }

  /** A person's open tasks and the ones finished in the last days, on one list or on all of theirs. */
  list(userId: string, options: { readonly list?: string } = {}): TaskView[] {
    return this.#store.list(userId, { ...options, doneSince: this.#now() - DONE_VISIBLE_MS }).map((row) => this.view(row));
  }

  /** A person's finished tasks, a page at a time, the last finished first. */
  finished(userId: string, limit: number, after?: { readonly doneAt: number; readonly id: string }): { readonly tasks: TaskView[]; readonly more: boolean } {
    const rows = this.#store.finished(userId, limit + 1, after);
    return { tasks: rows.slice(0, limit).map((row) => this.view(row)), more: rows.length > limit };
  }

  /** Changes a task's own fields and marks. The marks follow `#marks`; a finished task takes none, as nothing shows them. */
  update(id: string, input: TaskFieldsInput, by: "assistant" | "session" | "session_person" = "assistant"): TaskView {
    const task = this.#need(id);
    const patch: { -readonly [K in keyof TaskPatch]: TaskPatch[K] } = {};
    if (input.title !== undefined) patch.title = cutLine(input.title, TITLE_MAX);
    if (input.summary !== undefined) patch.summary = cutLine(input.summary, SUMMARY_MAX);
    if (input.summary) this.#summarizedAt.set(id, this.#now());
    if (input.resources !== undefined) patch.resources = input.resources.slice(0, RESOURCES_MAX);
    if (input.list !== undefined) patch.list = input.list;
    if (input.sourceKey !== undefined) patch.sourceKey = input.sourceKey;
    if (input.sourceLink !== undefined) patch.sourceLink = input.sourceLink;
    if (!task.doneAt) Object.assign(patch, this.#marks(task, input, by));
    const next = this.#store.update(id, patch, this.#now())!;
    if (by === "assistant" && !task.doneAt && (input.needsKind || input.proposedDone || input.waitingOn)) {
      this.#wrote(id, !input.needsKind && !input.proposedDone);
    }
    this.#changed();
    return this.view(next);
  }

  /**
   * The checks an assistant may have said the task waits on have a result: that it waits is out of date, and what its
   * session left to do (`todo`) stands again until the assistant says more.
   */
  checksCame(id: string, todo: string | null): void {
    const task = this.#store.get(id);
    if (!task || task.doneAt || !task.waitingOn || task.markedBy !== "assistant") return;
    const marks = todo ? this.#marks(task, { needsKind: "review", needsText: todo }, "session") : { waitingOn: null, markedBy: null };
    this.#store.update(id, marks, this.#now());
    this.#changed();
  }

  /**
   * The assistant that had the task's result did not get to look at it: it is its person's, as its session left it. One
   * that left nothing says that (`text`), or nobody would know to look. `quietly`: its person knows.
   */
  handedOver(id: string, text: string, quietly: boolean): void {
    const task = this.get(id);
    if (!task || task.doneAt) return;
    const { attention, activity, silent } = task.status;
    if (silent || ((attention === "news" || attention === "quiet") && !task.waitingOn && activity !== "watching"))
      this.#store.update(id, this.#marks(task, { needsKind: "review", needsText: text }, "server"), this.#now());
    if (quietly) this.#told.add(id);
    this.#changed();
  }

  /**
   * What writing these marks changes. A task stops for one reason: writing one takes the others off. A to-do or a result
   * needs its person now, so it ends a park whoever wrote it. One written or taken off is how the task stands from now
   * on: the turn it is in does not put back what stood before.
   */
  #marks(task: TaskRow, input: TaskMarksInput, by: TaskRow["markedBy"] = "assistant"): TaskPatch {
    if (input.needsKind !== undefined || input.waitingOn !== undefined || input.proposedDone !== undefined) this.#forget(task.id);
    if (input.proposedDone === true)
      return { ...MARKS_OFF, ...PARK_OFF, markedBy: by, proposedDone: true, doneNote: input.doneNote ? cutLine(input.doneNote, NOTE_MAX) : null };
    if (input.needsKind) {
      const needsText = input.needsText ? cutLine(input.needsText, NOTE_MAX) : null;
      return { ...MARKS_OFF, ...PARK_OFF, markedBy: by, needsKind: input.needsKind, needsText };
    }
    // Its own earlier to-do is out of date: what it waits on is what stands now. A park of its person's is
    // theirs; one whose time came is answered by this.
    if (input.waitingOn) return { ...MARKS_OFF, ...(task.parkedAt ? {} : PARK_OFF), markedBy: by, waitingOn: cutLine(input.waitingOn, NOTE_MAX) };
    // Nothing new said: only what was explicitly taken off, and who wrote it once nothing is left.
    const off = {
      ...(input.proposedDone === false ? { proposedDone: false, doneNote: null } : {}),
      ...(input.waitingOn === null ? { waitingOn: null } : {}),
      ...(input.needsKind === null ? { needsKind: null, needsText: null } : {}),
    };
    const left = { ...task, ...off };
    const stopped = saysWhy(left);
    return Object.keys(off).length && task.markedBy && !stopped ? { ...off, markedBy: null } : off;
  }

  /**
   * A new turn of the task's session began: what the last stop concluded no longer stands, unless the turn turns out to
   * change nothing (`turnEnded`). That goes for a finished one too: what is at work is on its person's list (who may
   * write in a finished task is `send_to_task`'s to say). Said twice of one turn, it keeps what stood before that.
   */
  turnStarted(id: string): void {
    this.#read.delete(id);
    this.#summarizedAt.delete(id);
    if (this.#store.get(id)?.doneAt) this.takenUp(id, false);
    const task = this.#store.get(id);
    if (!task) return;
    const before = this.#carried.get(id) ?? (saysWhy(task) ? stoodOf(task) : this.#before.get(id));
    this.#forget(id);
    if (before) this.#before.set(id, before);
    // Its person's park is not the last stop's conclusion: it stays while the session goes on in the background.
    // Of what it was stopped on, the park covers no more: if it stops on the same again, that is new.
    if (saysWhy(task) || task.parkOver !== null) this.#store.update(task.id, { ...MARKS_OFF, parkOver: null }, this.#now());
  }

  /** Whether a task says nothing yet of why its session stops: no mark on it, open, and not set aside by its person. */
  unsaid(id: string): boolean {
    const task = this.#store.get(id);
    return Boolean(task && !task.doneAt && !task.parkedAt && !saysWhy(task));
  }

  /** How the task stood before the turn it is in, if anything said so. */
  stoodBefore(id: string): StoodBefore | undefined {
    const before = this.#before.get(id);
    return before && standingOf(before);
  }

  /** Something new is so of the task: what it stood at before is over, and so is its person's knowing of it. */
  #forget(id: string): void {
    this.#before.delete(id);
    this.#carried.delete(id);
    this.#told.delete(id);
  }

  /**
   * What a session's closing message says of whose move it is and of where the work stands, when the session did not say
   * the first (extensions/task-standing.ts). It comes just before the turn is over: written on the task when it is
   * (`turnEnded`). `undefined`: it holds no more.
   */
  standingRead(id: string, reading: TaskReading | undefined): void {
    if (reading) this.#read.set(id, reading);
    else this.#read.delete(id);
  }

  /**
   * A turn of the task's session ended. The to-do line its last reply ended on is what it left its person: written as
   * "needs them, to look at", by the session, like a mark it wrote itself. Being its last word, it takes off what the
   * session marked earlier in the turn; whoever writes after it (its assistant finding the pull request waits on
   * reviewers, the server seeing it merged) replaces it in turn, and the next turn clears it.
   * A park still on after a turn its person started (`session_person`) was set during it ("remind me on Monday"), as
   * their message ends an older one: it holds, and the to-do comes back with it.
   * With no such line and nothing else said, what its closing message was read to say (`standingRead`) is written the
   * same way. Read to have changed nothing, the task stands as it did before the turn, which is no news to its person:
   * the answer is true then.
   * The summary is where the work stands as of this stop: the one written in this turn, or the one read. Without either
   * the one from before the turn goes, as nobody can say that it still holds. `goesOn`: the next turn is sure to come (a
   * command's end starts it, a message has), so the work has not stopped: what stood before waits for that one's end.
   */
  turnEnded(id: string, todo: string | undefined, by: "session" | "session_person" = "session", goesOn = false): boolean {
    const now = this.#now();
    const read = this.#read.get(id);
    const before = this.#before.get(id);
    const writtenAt = this.#summarizedAt.get(id);
    this.#read.delete(id);
    this.#summarizedAt.delete(id);
    this.#forget(id);
    const task = this.#store.get(id);
    if (!task) return false;
    const unsaid = this.unsaid(id);
    const standing = todo ? { stands: "person" as const, line: todo } : read?.standing;
    const asBefore = standing === STANDS_AS_BEFORE;
    const says = !asBefore && (todo || unsaid) ? standing : undefined;
    if (goesOn && unsaid && (!standing || asBefore) && before) this.#carried.set(id, before);
    const { parkedAt, parkUntil, parkNote } = task;
    const saidLater = by === "session_person" && parkHolds(task, now) ? { parkedAt, parkUntil, parkNote } : {};
    const restored = asBefore && unsaid && !goesOn && before !== undefined;
    const marks = restored ? before : says && !task.doneAt ? { ...this.#marks(task, marksOf(says), by), ...saidLater } : {};
    const fresh = writtenAt !== undefined && now - writtenAt <= OWN_SUMMARY_MS;
    const summary =
      read?.summary && !fresh && !asBefore ? cutLine(read.summary, SUMMARY_MAX) : writtenAt !== undefined || goesOn || asBefore ? task.summary : "";
    const patch = { ...marks, ...(summary === task.summary ? {} : { summary }) };
    if (Object.keys(patch).length === 0) return false;
    if (restored) this.#told.add(id);
    this.#store.update(id, patch, now);
    this.#changed();
    return restored;
  }

  /**
   * The task's pull requests are over: none is open, `pr` was merged last. The work is finished, and so is the
   * task, for its person, unless it is stopped on them or its session is doing something. Once for a pull request: when
   * its person takes it back or asks for more, the same merge does not finish it again. Nor does one that came while they
   * had it set aside (they said when they look at it), or while a follow-up looks after it (`followedUp`) or just
   * wrote what it found: that still has to reach them.
   */
  prMerged(id: string, pr: number, note = `PR #${pr} merged`, followedUp = false): TaskView | undefined {
    const task = this.#store.get(id);
    if (!task || task.doneAt || task.autoDonePr === pr) return undefined;
    // The server's other to-do, a week without news (`weekWithoutNews`), keeps what it waits on: the merge answers that one.
    const found = task.needsKind === "review" && task.markedBy === "server" && !task.waitingOn;
    if (task.parkedAt || task.wokeAt || followedUp || found) return void this.#store.update(id, { autoDonePr: pr }, task.updatedAt);
    if (task.needsKind === "input" || this.#facts(id).phase !== "idle") return undefined;
    const said = task.proposedDone && task.doneNote;
    this.#store.update(id, { ...MARKS_OFF, doneNote: said || note, autoDonePr: pr, markedBy: "server" }, this.#now());
    return this.close(id, DONE_BY_SERVER);
  }

  /**
   * Nothing came for a week on a task that waits on someone, or that never said why it stopped: its person is asked, with
   * that line as the to-do, rather than having it finished for them.
   */
  weekWithoutNews(id: string, text: string): void {
    const task = this.#store.get(id);
    if (!task || task.doneAt) return;
    this.#changed();
    this.#store.update(id, { ...this.#marks(task, { needsKind: "review", needsText: text }, "server"), waitingOn: task.waitingOn }, this.#now());
    this.#wrote(id, false);
  }

  /**
   * Marked done (`by`: `person`, the conversation it was closed in, or `DONE_BY_SERVER`). Who may do it is the caller's
   * rule (a person, or an assistant on their word). What it said stays, and its person writing there again opens it again;
   * its folder is cleaned up later (src/tasks/cleanup.ts).
   */
  close(id: string, by: string): TaskView {
    const task = this.#need(id);
    if (task.doneAt) return this.view(task);
    if (by === "person") this.#movedByPerson.add(id);
    this.#changed();
    // Done: whatever it waited on or what it needed of its person no longer says anything (a result it was ready with stays).
    const settled = { needsKind: null, needsText: null, waitingOn: null, ...PARK_OFF };
    const done = this.view(this.#store.update(id, { ...settled, doneAt: this.#now(), doneBy: by }, this.#now())!);
    this.#ended(id);
    return done;
  }

  /**
   * A finished task is written in: open again. When that only asked something on the side, it is ready to finish with
   * what came out of it (`turnEnded`); finishing it stays its person's.
   */
  takenUp(id: string, byPerson = true): void {
    const { doneNote, markedBy } = this.#need(id);
    this.reopen(id, byPerson);
    this.#carried.set(id, { ...MARKS_OFF, ...PARK_OFF, proposedDone: true, doneNote, markedBy });
  }

  reopen(id: string, byPerson = true): TaskView {
    this.#need(id);
    this.#forget(id);
    if (byPerson) this.#movedByPerson.add(id);
    this.#changed();
    // What was merged by now is behind it: only another merge finishes it again.
    const merged = this.#mergedPr(id);
    const heard = merged === undefined ? {} : { autoDonePr: merged };
    const open = this.#store.update(id, { doneAt: null, doneBy: null, ...heard, ...MARKS_OFF, ...PARK_OFF }, this.#now())!;
    this.#reopened();
    return this.view(open);
  }

  /** Set aside by its person until a time, with a line on why. A to-do on it, or what it is stopped on, stays and comes back with it. */
  park(id: string, until: number, note?: string): TaskView {
    const task = this.#need(id);
    if (task.doneAt) throw new Error("this task is done");
    this.#movedByPerson.add(id);
    this.#changed();
    const patch = {
      parkedAt: this.#now(),
      parkUntil: until,
      parkNote: note?.trim() ? cutLine(note, NOTE_MAX) : null,
      parkOver: parkedOver(this.view(task).status),
      wokeAt: null,
    };
    return this.view(this.#store.update(id, patch, this.#now())!);
  }

  /**
   * A follow-up about the task (`save_schedule` kind `watch` with its id) came back: with what it found, or with
   * nothing by its last day. That is its person's to look at now: written as a to-do (the server's mark), which ends a
   * park. Not told as a change of the task: the follow-up's own note is how its
   * person hears of it. Undefined when the task is finished or gone.
   */
  followUpCame(id: string, text: string): TaskView | undefined {
    const task = this.#store.get(id);
    if (!task || task.doneAt) return undefined;
    this.#changed();
    const patch = this.#marks(task, { needsKind: "review", needsText: text }, "server");
    this.#told.add(id);
    const row = this.#store.update(id, patch, this.#now())!;
    this.#wrote(id, false);
    return this.view(row);
  }

  /** Taken back by its person (「现在看」): its park ends, and so does one whose time came. */
  unpark(id: string): TaskView {
    this.#need(id);
    this.#movedByPerson.add(id);
    return this.#parkEnds(id)!;
  }

  /**
   * Its person wrote in its session: a park ends (a new reply alone ends none), and one whose time came has been
   * answered. Both are back when they only asked something on the side.
   */
  personWrote(id: string): void {
    const task = this.#store.get(id);
    if (!task || !(task.parkedAt || task.wokeAt)) return;
    this.#parkEnds(id);
    this.#carried.set(id, stoodOf(task));
  }

  /** Its session needs its person now (a question, a failure): a park from before does not hide that, and does not come back after. */
  needsPerson(id: string): TaskView | undefined {
    return this.#store.get(id)?.parkedAt ? this.#parkEnds(id) : undefined;
  }

  /**
   * Its park's time came. With something on it for its person (a to-do, a result), that is what comes back; with
   * nothing, it comes back as itself, the note its row's line, until they act on it. Undefined when it was not due.
   */
  parkTimeCame(id: string): TaskView | undefined {
    const task = this.#store.get(id);
    if (!task || task.doneAt || !parkDue(task, this.#now())) return undefined;
    this.#changed();
    const waiting = task.needsKind || task.proposedDone;
    const patch = waiting ? PARK_OFF : { ...PARK_OFF, parkNote: task.parkNote, wokeAt: this.#now() };
    return this.view(this.#store.update(id, patch, this.#now())!);
  }

  #parkEnds(id: string): TaskView | undefined {
    // It does not come back with what stood before the turn either.
    for (const stood of [this.#before, this.#carried]) {
      const kept = stood.get(id);
      if (kept) stood.set(id, { ...kept, ...PARK_OFF });
    }
    this.#changed();
    const row = this.#store.update(id, PARK_OFF, this.#now());
    return row ? this.view(row) : undefined;
  }

  /** The soonest time after `after` a park ends by itself (the watch looks then). */
  soonestParkEnd(after: number): number | undefined {
    return this.#store.soonestParkEnd(after);
  }

  /** An assistant is gone: what was on its list goes on another (their Gooko's). */
  moveList(userId: string, from: string, to: string): void {
    for (const row of this.#store.list(userId, { list: from, doneSince: 0 })) this.#store.update(row.id, { list: to }, this.#now());
    this.#changed();
  }

  /** The task, if it is finished. */
  finishedOf(id: string): TaskRow | undefined {
    const task = this.#store.get(id);
    return task?.doneAt ? task : undefined;
  }

  #need(id: string): TaskRow {
    const task = this.#store.get(id);
    if (!task) throw new Error(`no such task: ${id}`);
    return task;
  }

  /** A person's tasks, and whether anything a card shows changed since this was last called. */
  shown(userId: string): { readonly changed: boolean; readonly tasks: TaskView[] } {
    const tasks = this.list(userId);
    const before = this.#shown.get(userId);
    const now = new Map(
      tasks.map((task) => [
        task.id,
        JSON.stringify([
          task.status,
          task.title,
          task.summary,
          task.list,
          task.resources,
          task.parkedAt,
          task.parkUntil,
          task.parkNote,
          task.doneNote,
          task.doneBy,
          task.projectId,
        ]),
      ]),
    );
    this.#shown.set(userId, now);
    return { changed: before?.size !== now.size || [...now].some(([id, shown]) => before.get(id) !== shown), tasks };
  }

  /**
   * Which of a person's `tasks` changed place (`attention` and `reason`) since this was last called. The first call after
   * a start only takes stock (nothing is reported for what was already so, nor for where tasks stand the first time this
   * is worked out after an update).
   */
  transitions(userId: string, tasks: readonly TaskView[]): TaskTransition[] {
    const before = this.#places.get(userId);
    const transitions: TaskTransition[] = [];
    for (const task of tasks) {
      const was = before?.get(task.id);
      if (before && (was?.attention !== task.status.attention || was.reason !== task.status.reason))
        transitions.push({
          task,
          ...(was ? { from: was } : {}),
          ...(this.#movedByPerson.has(task.id) ? { byPerson: true } : {}),
          ...(this.#told.has(task.id) ? { told: true } : {}),
        });
      this.#movedByPerson.delete(task.id);
      this.#told.delete(task.id);
    }
    this.#places.set(userId, new Map(tasks.map((task) => [task.id, { attention: task.status.attention, reason: task.status.reason }])));
    return transitions;
  }

  /** Everyone with tasks, and everyone whose list was looked at before (their last task may just have gone). */
  owners(): string[] {
    return [...new Set([...this.#store.owners(), ...this.#shown.keys()])];
  }
}
