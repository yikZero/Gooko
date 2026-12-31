// Whose move it is when a session stops, read from its closing message when it did not say (extensions/task-standing.ts).

/** Its person has to act; it waits on someone else; it is delivered. */
export const STANDS = ["person", "others", "done"] as const;
export type Stand = (typeof STANDS)[number];

export interface TaskStanding {
  readonly stands: Stand;
  /** What its person has to do, who it waits on and for what, or what came out. */
  readonly line: string;
}

/** The run changed nothing of it: it only answered something on the side. The task goes back to where it stood before. */
export const STANDS_AS_BEFORE = "same";

/** How a task stood before a run, as its closing message is read against it; `aside`: put off until later. */
export interface StoodBefore {
  readonly stands: Stand | "aside";
  readonly line?: string;
}

/** What a closing message was read to say. */
export interface TaskReading {
  readonly standing?: TaskStanding | typeof STANDS_AS_BEFORE;
  /** Where the work stands. */
  readonly summary?: string;
}
