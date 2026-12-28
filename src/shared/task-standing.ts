// Whose move it is when a session stops, read from its closing message when it did not say (extensions/task-standing.ts).

/** Its person has to act; it waits on someone else; it is delivered. */
export const STANDS = ["person", "others", "done"] as const;
export type Stand = (typeof STANDS)[number];

export interface TaskStanding {
  readonly stands: Stand;
  /** What its person has to do, who it waits on and for what, or what came out. */
  readonly line: string;
}
