// Whose a task is once its session stopped: the one record of it. Work an assistant handed out comes back to that
// assistant, and is its to look at until it has; only then, by what it wrote on the task or else by what the task's
// session said, is it their person's. Nothing else says so: where the task is listed, what is notified and whether the
// assistant's wake waits for the checks of a pull request all read this.
//
// What has to hold, whatever happens in between: a task nobody works on is one its person sees. So a record ends with
// the turn that read the result, and by itself when that turn never comes (`LIMIT_MS`), fails or is stopped.
// No `node:sqlite` import: the Tear model runs the same rules over a Map.

import type { HandedBack } from "./state.ts";

/** A result is looked at within this time of reaching its assistant, or it goes to their person (the slowest of 188 took 11 minutes). */
export const LIMIT_MS = 30 * 60_000;
/** A result waits for its pull request's checks at most this long, to be told together with theirs. */
export const HOLD_MS = 10 * 60_000;
/** Checks without a result after this long are told of as that. */
export const LATE_MS = 60 * 60_000;

export interface HandBack {
  readonly task: string;
  readonly assistant: string;
  /** Since when the assistant could look at it. */
  readonly at: number;
  /** It waits for its pull request's checks, until then at most. */
  readonly until: number | null;
  /** The assistant has looked, and the task stands as its marks say; its person heard of that from the assistant. */
  readonly over: boolean;
  /** What the task's session left to do as it stopped. */
  readonly todo: string | null;
}

export interface HandBackRows {
  get(task: string): HandBack | undefined;
  set(row: HandBack): void;
  delete(task: string): void;
  all(): HandBack[];
}

/** A task's result goes to the assistant that handed it out. `holds`: not before its pull request was looked at. */
export function handTo(rows: HandBackRows, task: string, assistant: string, now: number, { holds = false, todo = null as string | null } = {}): void {
  rows.set({ task, assistant, at: now, until: holds ? now + HOLD_MS : null, over: false, todo });
}

/** A task's result goes into a turn of its assistant's (src/sessions/news.ts takeNotes). */
export function readBy(rows: HandBackRows, task: string, assistant: string, now: number): boolean {
  const row = rows.get(task);
  if (!row || row.over || row.assistant !== assistant) return false;
  rows.set({ ...row, at: now, until: null });
  return true;
}

export interface HandBacksDeps {
  readonly rows: HandBackRows;
  readonly now: () => number;
  /** Whether the result still waits to be handed to the assistant. */
  readonly unread: (assistant: string, task: string) => boolean;
  /** Whether the assistant is in a turn that goes on by itself. */
  readonly working: (assistant: string) => boolean;
  /** Whether the assistant is still there: one can be deleted. */
  readonly there: (assistant: string) => boolean;
  /** Whether a background command of the assistant's starts its next turn. */
  readonly awaitsJob: (assistant: string) => boolean;
  /** Where the checks of its open pull requests stand: to wait for, with a result nobody told the assistant, or neither. */
  readonly checks: (task: string) => "waits" | "untold" | "quiet";
  /** Hands the assistant the result that waits for it. */
  readonly wake: (assistant: string, task: string) => void;
  /** Tells the assistant of the checks' result, or that there is none yet, and wakes it. */
  readonly tell: (assistant: string, task: string) => void;
  /** What the assistant wrote on the task while the checks ran is out of date with their result. */
  readonly checksCame: (row: HandBack) => void;
  /** The task is its person's again without having been looked at. `quietly`: they know. */
  readonly returned: (row: HandBack, quietly: boolean) => void;
  readonly changed: () => void;
}

/** How a turn of an assistant's ended. `failed`: it broke off; `stopped`: by its person. */
export type TurnEnd = "done" | "failed" | "stopped";

/** What a turn that is over had read, for its end to decide of. */
export interface Looked {
  readonly rows: readonly HandBack[];
  readonly how: TurnEnd;
}

export class HandBacks {
  readonly #deps: HandBacksDeps;
  /** What a turn that is over had read, until its end is settled: no later turn's. By the `at` of its row then. */
  readonly #settling = new Map<string, number>();

  constructor(deps: HandBacksDeps) {
    this.#deps = deps;
  }

  /** `handTo`, of a session that just stopped. */
  hand(task: string, assistant: string, todo: string | null, holds: boolean): void {
    handTo(this.#deps.rows, task, assistant, this.#deps.now(), { holds, todo });
    this.#deps.changed();
  }

  /** As it stood: what its session went on with did not begin. */
  restore(row: HandBack): void {
    this.#deps.rows.set(row);
    this.#deps.changed();
  }

  /** Its session works again, it is finished or gone, or its person took it over. */
  clear(task: string): void {
    if (!this.#deps.rows.get(task)) return;
    this.#deps.rows.delete(task);
    this.#deps.changed();
  }

  /** The record while the assistant has the task. */
  held(task: string): HandBack | undefined {
    const row = this.#deps.rows.get(task);
    return row && !row.over ? row : undefined;
  }

  /** Whether the assistant has looked at how the task stands now, and told its person. */
  over(task: string): boolean {
    return this.#deps.rows.get(task)?.over === true;
  }

  /** The tasks an assistant is not to be woken for yet. */
  waiting(assistant: string): string[] {
    return this.#deps.rows.all().flatMap((row) => (row.assistant === assistant && !row.over && row.until !== null ? [row.task] : []));
  }

  /** Where a task stands while its assistant has it. */
  standing(task: string): HandedBack | undefined {
    const row = this.held(task);
    if (!row) return undefined;
    // Until its pull requests were looked at, nobody knows that it waits for checks.
    if (row.until !== null) return this.#deps.checks(task) === "waits" ? "checks" : "waits";
    return !this.#deps.unread(row.assistant, task) && this.#deps.working(row.assistant) ? "looking" : "waits";
  }

  /** The assistant wrote on the task where it stands. `waits`: that it waits on something, which is so for running checks anyway. */
  wrote(task: string, waits: boolean): void {
    const row = this.held(task);
    if (!row || (waits && this.#deps.checks(task) !== "quiet")) return;
    this.#over(row);
  }

  /** The pull requests of a task were read. */
  checksRead(task: string): void {
    const row = this.held(task);
    if (row && row.until !== null && this.#deps.checks(task) !== "waits") this.#goOn(row);
  }

  /** What the assistant's turn that ends now has read: asked before anything is waited for, as its next turn may read more. */
  looked(assistant: string, how: TurnEnd): Looked {
    const { rows, now, unread, awaitsJob } = this.#deps;
    const read = rows
      .all()
      .filter(
        (row) => row.assistant === assistant && !row.over && row.until === null && !unread(assistant, row.task) && this.#settling.get(row.task) !== row.at,
      );
    // However long it looked, what its end comes to is not late.
    const its = read.map((row) => ({ ...row, at: now() }));
    for (const row of its) rows.set(row);
    // Its own command starts its next turn: it still has them, and that turn's end decides.
    if (how === "done" && awaitsJob(assistant)) return { rows: [], how };
    for (const row of its) this.#settling.set(row.task, row.at);
    return { rows: its, how };
  }

  /** That turn is over, and how its tasks' pull requests stand was read since. */
  turnEnded({ rows, how }: Looked): void {
    for (const before of rows) {
      if (this.#settling.get(before.task) === before.at) this.#settling.delete(before.task);
      const row = this.held(before.task);
      // Meanwhile taken up, written on, or handed over anew: a later turn's to end.
      if (row?.assistant !== before.assistant || row.at !== before.at || row.until !== null) continue;
      if (how !== "done") this.#back(row, how === "stopped");
      else if (this.#deps.checks(row.task) === "waits") this.#deps.rows.set({ ...row, until: this.#deps.now() + LATE_MS });
      else if (this.#deps.checks(row.task) === "untold") this.#goOn(row);
      else this.#over(row);
    }
    this.#deps.changed();
  }

  /** Time went by. */
  tick(): void {
    const now = this.#deps.now();
    for (const row of this.#deps.rows.all()) {
      if (row.over) continue;
      if (!this.#deps.there(row.assistant)) {
        this.#back(row, false);
        continue;
      }
      if (row.until !== null) {
        if (now >= row.until) this.#goOn(row, true);
        continue;
      }
      if (now - row.at < LIMIT_MS) continue;
      const read = !this.#deps.unread(row.assistant, row.task);
      if (read && (this.#deps.working(row.assistant) || this.#deps.awaitsJob(row.assistant))) continue;
      this.#back(row, false);
    }
  }

  /** The wait for the checks is over, one way or the other (`late`): the assistant goes on with the task. */
  #goOn(row: HandBack, late = false): void {
    const { rows, now, unread, checks, wake, tell, checksCame } = this.#deps;
    const waiting = unread(row.assistant, row.task);
    if (!waiting && !late && checks(row.task) !== "untold") {
      this.#over(row);
      return;
    }
    rows.set({ ...row, at: now(), until: null });
    if (waiting) wake(row.assistant, row.task);
    else {
      checksCame(row);
      tell(row.assistant, row.task);
    }
    this.#deps.changed();
  }

  #over(row: HandBack): void {
    this.#deps.rows.set({ ...row, until: null, over: true });
    this.#deps.changed();
  }

  #back(row: HandBack, quietly: boolean): void {
    this.#deps.rows.delete(row.task);
    this.#deps.returned(row, quietly);
    this.#deps.changed();
  }
}
