// The words for where a task stands. The server decides what a row says (`row`, `word`: src/shared/task-view.ts); this
// words its keys and puts the line together, for the sidebar and the inbox page. No React: tested from Node
// (test/desktop-tasks.test.ts).
import type { RowMark, TaskInfo, TaskWord } from "../../../../../src/protocol.ts";
import type { PlainMessageKey, Translate } from "../../i18n.ts";

const WORD_KEY = {
  question: "tasks.reason.question",
  failed: "tasks.reason.failed",
  todo: "tasks.reason.todo",
  ready: "tasks.reason.ready",
  woke: "tasks.reason.woke",
  reply: "tasks.reason.reply",
  running: "tasks.reason.running",
  parked: "tasks.reason.parked",
  idle: "tasks.reason.idle",
  done: "tasks.reason.done",
  queued: "tasks.state.queued",
  preparing: "tasks.state.preparing",
  jobs: "tasks.state.jobs",
  checks: "tasks.state.checks",
  watching: "tasks.state.watching",
  pr: "tasks.state.pr",
} as const satisfies Record<Exclude<TaskWord, "handing_back">, PlainMessageKey>;

export interface RowTextOptions {
  /** A time ahead, as the interface says it ("18:00", "Dec 18, 09:00"). */
  readonly when: (at: number) => string;
  /** How long something has gone on, in minutes ("14 min"); empty in its first. */
  readonly sinceText: (at: number) => string;
  /** The assistant whose list a task is on (a result handed back goes to it). */
  readonly listName: (list: string) => string;
}

export const wordText = (task: Pick<TaskInfo, "list">, word: TaskWord, t: Translate, opts: Pick<RowTextOptions, "listName">): string =>
  word === "handing_back" ? t("tasks.state.handingBack", { name: opts.listName(task.list) }) : t(WORD_KEY[word]);

/** What a row's mark says, for a conversation that is no task. */
const MARK_WORD = { needs: "question", running: "running", new: "reply" } as const satisfies Record<RowMark, TaskWord>;

export const markText = (mark: RowMark, t: Translate): string => t(WORD_KEY[MARK_WORD[mark]]);

/** What a task's mark says: why it needs its person, or what keeps it busy, where the task says that itself. */
export const markWord = ({ mark, attention, word }: Pick<TaskInfo, "mark" | "attention" | "word">): TaskWord | undefined =>
  mark && (attention === "blocked" || attention === "running" ? word : MARK_WORD[mark]);

/** The one muted line of a task's row ("Time’s up: waiting on the invoice"), and what stands at its end: until when, or for how long ("Until 18:00"). `lead`: the word it starts with. */
export function rowParts(
  task: Pick<TaskInfo, "list" | "row">,
  t: Translate,
  opts: RowTextOptions,
  lead: TaskWord | undefined = task.row.word,
): { readonly says: string; readonly when: string } {
  const { line, until, next, since } = task.row;
  const word = lead && wordText(task, lead, t, opts);
  const says = word && line ? t("tasks.reason.withLine", { word, line }) : word || line;
  const when = until
    ? t("tasks.parkedUntil", { when: opts.when(until) })
    : next
      ? t("tasks.nextCheck", { when: opts.when(next) })
      : since
        ? opts.sinceText(since)
        : "";
  return says ? { says, when } : { says: when, when: "" };
}

/** Both as one line, for a tooltip or a screen reader ("Needs the design, Until 18:00"). */
export function rowText(...of: Parameters<typeof rowParts>): string {
  const { says, when } = rowParts(...of);
  return [says, when].filter(Boolean).join(of[1]("common.factJoin"));
}
