// What the routine list and the detail dialog show of a routine, apart from the server's ScheduleInfo.
import type { ScheduleAmiss } from "../../../../../src/protocol.ts";

export type RunOutcome = "done" | "needs" | "blocked" | "failed" | "skipped" | "running";

/** One past run, newest first in a list. */
export type RunEntry = {
  key: string;
  at: number;
  outcome: RunOutcome;
  summary: string;
  /** How many skipped runs in a row it stands for, when it is more than one. */
  times?: number;
  duration?: string;
  /** After the time: by hand, caught up late. */
  note?: string;
  onOpen?: () => void;
};

export type ScheduleItem = {
  id: string;
  name: string;
  /** "Every day 09:45". */
  cadence: string;
  /** The assistant it works for, unless the list is of one or it is the person's own Gooko. */
  owner?: string;
  project?: string;
  paused: boolean;
  /** A run is going now (or was just started here). */
  running: boolean;
  last?: RunEntry;
  /** How its last run went wrong, as the server says it (`ScheduleInfo.lastAmiss`). */
  amiss?: ScheduleAmiss;
};
