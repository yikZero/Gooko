// What a conversation's Pi may ask about tasks through the bridge (src/shared/bridge-methods.ts, area `tasks`): an
// assistant reads and keeps its list, a session keeps its own task, and either closes a task only on its person's word.
// Assistants and routines also hang out suggestions: work they noticed, or that their person asked to note for later.

import { type ClientError, clientError } from "../client-errors.ts";
import type { ConversationInfo } from "../protocol.ts";
import { isMainId } from "../shared/conversation-ids.ts";
import { humanizeGookoUris } from "../shared/gooko-uri.ts";
import { cutLine, safeSlice } from "../shared/message-format.ts";
import { STANDS, STANDS_AS_BEFORE, type Stand } from "../shared/task-standing.ts";
import { ATTENTIONS } from "../shared/task-view.ts";
import type { ConversationRow } from "../store.ts";
import { lastMoved } from "./cleanup.ts";
import { checkSetAside } from "./requests.ts";
import { type SourceInput, sourceOf } from "./source-key.ts";
import { DONE_BY_SERVER } from "./state.ts";
import type { TaskResource } from "./store.ts";
import type { SuggestionRow, Suggestions } from "./suggestions.ts";
import { RESOURCES_MAX, type TaskFieldsInput, type Tasks, type TaskView } from "./tasks.ts";

export interface TaskDialogContext {
  readonly tasks: Tasks;
  readonly suggestions: Suggestions;
  /** Whether a person takes suggestions they did not ask for (Settings). */
  readonly takesSuggestions: (userId: string) => boolean;
  /** The routine a run conversation belongs to (its suggestions are that routine's to take back). */
  readonly routineOf: (row: ConversationRow) => string | undefined;
  /** Whether the turn a conversation is in began with its person's own message. */
  readonly personStartedTurn: (conversationId: string) => boolean;
  /** Whether a session whose turn ends has not stopped for good: a card or a command it waits for takes it on. */
  readonly goesOn: (row: ConversationRow) => boolean;
  /** A task's session as the apps list it. */
  readonly sessionOf: (id: string) => ConversationInfo | undefined;
  /** Whether a session is in a turn that does not itself wait on its person's answer. */
  readonly atWork: (id: string) => boolean;
  /** Whether a session is in a turn or being set up. */
  readonly isBusy: (conversationId: string) => boolean;
  /** The person's assistants' conversations, by id or name (`main` for their own Gooko): to move a task to another list. */
  readonly listOf: (row: ConversationRow, assistant: string) => string;
  /** The name a list goes by (the assistant's). */
  readonly listName: (list: string) => string;
}

const MARKED_BY = {
  assistant: "an assistant",
  session: "its session",
  session_person: "its session, in a turn your person's own message started there",
  server: "the server",
} as const;

/** A task as an assistant reads it: what it would see on the card, in the tools' own words. */
export function taskForModel(task: TaskView, listName?: string): Record<string, unknown> {
  const { status } = task;
  return {
    id: task.id,
    title: task.title,
    ...(task.summary ? { summary: task.summary } : {}),
    attention: status.attention,
    reason: status.reason,
    ...(status.line ? { line: status.line } : {}),
    ...(status.activity ? { activity: status.activity } : {}),
    ...(status.nextCheck ? { next_check: new Date(status.nextCheck).toISOString() } : {}),
    ...(status.since ? { waiting_since: new Date(status.since).toISOString() } : {}),
    ...(task.waitingOn && !task.doneAt ? { waiting_on: task.waitingOn } : {}),
    ...(status.attention === "parked" && task.parkUntil
      ? { ...(task.parkNote ? { park_note: task.parkNote } : {}), park_until: new Date(task.parkUntil).toISOString() }
      : {}),
    ...(listName ? { list: listName } : {}),
    ...(task.projectId ? { project: task.projectId } : {}),
    ...(task.markedBy && !task.doneAt ? { marked_by: MARKED_BY[task.markedBy] } : {}),
    ...(task.resources.length ? { resources: task.resources } : {}),
    ...(task.doneAt
      ? {
          done_at: new Date(task.doneAt).toISOString(),
          ...(task.doneNote ? { done_note: task.doneNote } : {}),
          ...(task.doneBy === DONE_BY_SERVER ? { done_by: "server" } : {}),
        }
      : {}),
  };
}

/** The words of a task in the list stay this short: every one of them is there, and `get_task` has them whole. */
const LISTED_SUMMARY_MAX = 100;
const LISTED_LINE_MAX = 160;

/** A task in the list: short, and with what is known of its session without looking into it. */
function listedForModel(task: TaskView, session: ConversationInfo | undefined, atWork: boolean, listName?: string): Record<string, unknown> {
  // Its pages are for whoever looks at this one; a line that only repeats what it waits on is said once.
  const { resources: _resources, summary, line, waiting_on, ...rest } = taskForModel(task, listName) as Record<string, string | undefined>;
  const short = (key: string, text: string | undefined, max: number) => (text ? { [key]: cutLine(text, max) } : {});
  const { pr } = session ?? {};
  return {
    ...rest,
    ...short("summary", summary, LISTED_SUMMARY_MAX),
    ...short("line", line === waiting_on ? undefined : line, LISTED_LINE_MAX),
    ...short("waiting_on", waiting_on, LISTED_LINE_MAX),
    // Set aside, or with a question open beside its work: where it stands does not say that it runs.
    ...(atWork && task.status.attention !== "running" ? { running: true } : {}),
    ...(session?.origin === "owner" ? { opened_by_person: true } : {}),
    ...(session?.branch ? { branch: session.branch } : {}),
    ...(pr
      ? { pr: { number: pr.number, url: pr.url, state: pr.state, ...(pr.draft ? { draft: true } : {}), ...(pr.checks ? { checks: pr.checks } : {}) } }
      : {}),
    last_active: `${new Date(lastActive(task, session)).toISOString().slice(0, 16)}Z`,
  };
}

const lastActive = (task: TaskView, session: ConversationInfo | undefined): number => lastMoved(task, { lastActivity: session?.updatedAt });

/** What a `list_tasks` call narrows the list to. One it cannot read is refused, not taken as none. */
function narrowedTo(input: Record<string, unknown>): { readonly places?: readonly string[]; readonly since?: number } {
  const { attention } = input;
  if (attention !== undefined && !(Array.isArray(attention) && attention.every((one) => ATTENTIONS.includes(one))))
    throw new Error(`attention is a list of: ${ATTENTIONS.join(", ")}`);
  const since = timeOf(input.active_since);
  if (input.active_since !== undefined && since === undefined) throw new Error("active_since is a time: ISO-8601 with its offset");
  return { ...(attention?.length ? { places: attention } : {}), ...(since === undefined ? {} : { since }) };
}

/** A waiting suggestion as the one that may take it back reads it. */
export function suggestionForModel(suggestion: SuggestionRow, now: number, routineId?: string, listName?: string): Record<string, unknown> {
  return {
    id: suggestion.id,
    title: suggestion.title,
    ...(listName ? { list: listName } : {}),
    ...(suggestion.why ? { why: suggestion.why } : {}),
    ...(suggestion.noticed ? { noticed: suggestion.noticed } : {}),
    ...(suggestion.sourceLink ? { source: suggestion.sourceLink } : suggestion.sourceKey ? { source: suggestion.sourceKey } : {}),
    ...(suggestion.projectId ? { project: suggestion.projectId } : {}),
    ...(suggestion.asked ? { asked_by_person: true } : {}),
    waiting_days: Math.max(0, Math.floor((now - suggestion.createdAt) / 86_400_000)),
    ...(suggestion.routineId ? { from_routine: true } : {}),
    ...(routineId && suggestion.routineId === routineId ? { from_this_routine: true } : {}),
  };
}

export const noSuchTask = (id: string): ClientError =>
  clientError(`No such task: ${id}`, `没有这个任务：${id}`, "not_found", "list_tasks lists them with their ids.");
export const WAITING_SUGGESTIONS_HINT = "list_tasks with suggestions: true lists those that wait.";

/** A time a tool gave: ISO-8601 or epoch milliseconds. */
function timeOf(raw: unknown): number | undefined {
  const at = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() ? Date.parse(raw.trim()) : Number.NaN;
  return Number.isFinite(at) && at > 0 ? at : undefined;
}

function sourceInput(raw: unknown): SourceInput | string | undefined {
  if (typeof raw === "string") return raw;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const { app, id, thread, link } = raw as Record<string, unknown>;
  const text = (value: unknown) => (typeof value === "string" && value.trim() && value.length <= LINK_MAX ? value.trim() : undefined);
  return {
    ...(text(app) ? { app: text(app)! } : {}),
    ...(text(id) ? { id: text(id)! } : {}),
    ...(text(thread) ? { thread: text(thread)! } : {}),
    ...(text(link) ? { link: text(link)! } : {}),
  };
}

/**
 * Hangs out the suggestion a tool call describes (`suggest_task`, or `notify_user` with one), on the caller's list: a
 * routine's goes on the list of the conversation it runs for. A person's Gooko and its routines may name the assistant
 * whose work it is (`list`), so the session that starts on it is that assistant's. The answer says what became of it, in
 * the caller's words. A person who turned suggestions off gets only those they asked for.
 */
export function hangSuggestion(
  { suggestions, takesSuggestions }: Pick<TaskDialogContext, "suggestions" | "takesSuggestions">,
  row: ConversationRow,
  routineId: string | undefined,
  input: Record<string, unknown>,
  listOf: (assistant: string) => string,
  /** What its person asked to have noted (`suggest_task` in a conversation): it waits until they start it or drop it. */
  asked?: { readonly project?: string },
): Record<string, unknown> {
  const text = (key: string) => wordsIn(input, key);
  const title = text("title");
  if (!title) throw new Error("title is required");
  if (!asked && !takesSuggestions(row.userId)) {
    return {
      suggested: false,
      reason:
        "Your person turned off suggestions they did not ask for; nothing was added. Do not offer it another way or ask them to turn it on. What they need to know about it still belongs in your report or reply.",
    };
  }
  const source = sourceOf(sourceInput(input.source));
  const sourceUpdatedAt = timeOf(input.source_updated_at);
  const mine = row.kind === "run" ? row.ownerConversation : row.id;
  const named = text("list");
  const list = named ? listOf(named) : mine;
  if (list !== mine && !isMainId(mine)) throw clientError("Only Gooko suggests work for another assistant’s list", "只有 Gooko 能把建议放到别的助手的列表");
  const outcome = suggestions.suggest({
    userId: row.userId,
    list,
    ...(list !== mine ? { movesFrom: mine } : {}),
    ...(asked ? { asked: true, ...(asked.project ? { projectId: asked.project } : {}) } : {}),
    title,
    ...(text("why") ? { why: text("why")! } : {}),
    ...(text("noticed") ? { noticed: text("noticed")! } : {}),
    ...(text("plan") ? { plan: text("plan")! } : {}),
    sourceKind: row.kind === "run" ? "routine" : "conversation",
    ...(source.key ? { sourceKey: source.key } : {}),
    ...(source.app ? { sourceApp: source.app } : {}),
    ...(source.link ? { sourceLink: source.link } : {}),
    ...(sourceUpdatedAt ? { sourceUpdatedAt } : {}),
    ...(routineId ? { routineId } : {}),
  });
  if ("suggestion" in outcome) {
    return {
      suggested: true,
      id: outcome.suggestion.id,
      ...(outcome.updated ? { note: "A suggestion for this source was already waiting; it now says this instead (nothing was added)." } : {}),
    };
  }
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  return {
    suggested: false,
    reason:
      outcome.refused === "task"
        ? `This is already a task (${outcome.taskId}); nothing was added.`
        : outcome.refused === "dismissed"
          ? `Your person said no to this not long ago; it can be suggested again after ${day(outcome.until ?? 0)}.`
          : outcome.until
            ? `A suggestion for this went unanswered. It can come back once its source has moved (give source_updated_at), or after ${day(outcome.until)}.`
            : "A suggestion for this went unanswered and its source has not moved since; it comes back only when something new happens there.",
  };
}

const WATCH_HINT =
  "The task now says what it waits on; your person is asked about it when nothing moves for a week. Nobody looks for the answer by itself: when the work cannot move without it, set up a follow-up (save_schedule kind 'watch') with task set to this task's id, looking where it could come: what it finds comes back on this task as its to-do (have the watch pass wake: true when the answer should resume the task at once).";
const SESSION_WATCH_HINT =
  "The task now says what it waits on; your person is asked about it when nothing moves for a week. Nobody looks for the answer by itself: when the work cannot move without it, say so in your reply, so the assistant that opened you can set up a follow-up.";

/** A text field, which the apps show as plain text; undefined when not given. */
function wordsIn(input: Record<string, unknown>, key: string): string | undefined {
  const value = input[key];
  return (typeof value === "string" && humanizeGookoUris(value).trim()) || undefined;
}

/** The same for a field that can be cleared: its value, `null` for the word none (clears it), undefined when not given. */
function field(input: Record<string, unknown>, key: string): string | null | undefined {
  const text = wordsIn(input, key);
  return text && /^none$/i.test(text) ? null : text;
}

/** A link longer than this is not kept (a card shows it, an app opens it). */
const LINK_MAX = 2000;

/** What was left out of a call is put in `not`, in words for the model: unsaid, the answer would read as if it stood there. */
function resourcesOf(raw: unknown, not: string[]): TaskResource[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  if (raw.length > RESOURCES_MAX) not.push(`resources after the first ${RESOURCES_MAX}`);
  return raw.slice(0, RESOURCES_MAX).flatMap((item) => {
    const { kind, name, link } = (item ?? {}) as { kind?: unknown; name?: unknown; link?: unknown };
    if (typeof name !== "string" || !name.trim()) {
      not.push("a resource without a name");
      return [];
    }
    const opens = typeof link === "string" && link.length <= LINK_MAX && /^https?:\/\/\S+$/.test(link.trim());
    if (link && !opens) not.push(`the link of ${JSON.stringify(name)} (only an http or https address of up to ${LINK_MAX} characters is kept)`);
    return [
      {
        kind: typeof kind === "string" && kind.trim() ? safeSlice(kind.trim(), 0, 20) : "other",
        name: safeSlice(name.trim(), 0, 60),
        ...(opens ? { link: link.trim() } : {}),
      },
    ];
  });
}

/** The marks and fields of a call, as `Tasks.update` takes them, and what of it cannot be written on `task`. */
function fieldsOf(input: Record<string, unknown>, task: TaskView): { fields: TaskFieldsInput; not: string[] } {
  const needs = field(input, "needs_you");
  if (needs !== undefined && needs !== null && needs !== "input" && needs !== "review") throw new Error("needs_you is input, review or none");
  const not: string[] = [];
  const resources = resourcesOf(input.resources, not);
  const waitingOn = field(input, "waiting_on");
  const needsText = field(input, "needs_text");
  const doneNote = field(input, "done_note");
  const ready = typeof input.ready_to_close === "boolean" ? input.ready_to_close : undefined;
  if (needsText && !needs) not.push("needs_text (it goes with needs_you: input or review)");
  if (doneNote && !ready) not.push("done_note (it goes with ready_to_close: true)");
  // In the order `Tasks` takes them. With later_until, waiting_on is why the task is set aside, beside a to-do.
  const waits = waitingOn && input.later_until === undefined;
  const marks = [ready && "ready_to_close", needs && "needs_you", waits && "waiting_on"].filter((mark) => typeof mark === "string");
  if (task.doneAt && marks.length) not.push(`${marks.join(", ")} (the task is finished; send_to_task opens it again when your person asks for more)`);
  else if (marks.length > 1) not.push(`${marks.slice(1).join(", ")} (a task stops for one reason: ${marks[0]} was written)`);
  // A title is whatever it says: `none` clears other fields, but is a word like any other here.
  const title = typeof input.title === "string" && input.title.trim() ? input.title.trim() : undefined;
  const summary = field(input, "summary");
  const fields = {
    ...(title ? { title } : {}),
    ...(summary !== undefined ? { summary: summary ?? "" } : {}),
    ...(waitingOn !== undefined ? { waitingOn } : {}),
    ...(needs !== undefined ? { needsKind: needs as "input" | "review" | null, ...(needsText !== undefined ? { needsText } : {}) } : {}),
    ...(ready !== undefined ? { proposedDone: ready, ...(doneNote !== undefined ? { doneNote } : {}) } : {}),
    ...(resources ? { resources } : {}),
  };
  return { fields, not };
}

export function handleTaskDialog(ctx: TaskDialogContext, row: ConversationRow, method: string, input: Record<string, unknown>): unknown {
  const { tasks } = ctx;
  const own = (id: string): TaskView => {
    const task = tasks.get(id);
    if (!task || task.userId !== row.userId) throw noSuchTask(id);
    return task;
  };
  /** A task an assistant may change: one on its own list; a person's Gooko reaches the lists of their other assistants too. */
  const reachable = (id: string): TaskView => {
    const task = own(id);
    if (task.list !== row.id && !isMainId(row.id)) throw clientError(`${id} is on another assistant’s list`, `${id} 在别的助手的列表上`);
    return task;
  };
  const text = (key: string) => wordsIn(input, key);
  /** When a call sets the task aside for its person (`later_until`): theirs to say, so only in answer to them. */
  const laterUntil = (): number | undefined => {
    if (input.later_until === undefined) return undefined;
    const until = timeOf(input.later_until);
    if (until === undefined) throw new Error("later_until is a time: ISO-8601 with its offset");
    if (!ctx.personStartedTurn(row.id))
      throw clientError(
        "Only your person sets a task aside: later_until goes with a turn their message started. Say what the work waits on with waiting_on instead.",
        "只有本人能把任务放到「稍后」，later_until 只能在本人发话的这一轮用。请改用 waiting_on 说明在等什么",
      );
    return until;
  };
  /**
   * The fields of a call written on a task, and the task set aside when its person asked for that: then `waiting_on` is
   * why it is set aside, and a to-do on the task stays and comes back with it. A refused call changes nothing.
   */
  const write = (task: TaskView, fields: TaskFieldsInput, by?: "session" | "session_person"): TaskView => {
    const until = laterUntil();
    if (until === undefined) return tasks.update(task.id, fields, by);
    checkSetAside(task, until);
    const { waitingOn, ...rest } = fields;
    tasks.update(task.id, waitingOn === null ? fields : rest, by);
    return tasks.park(task.id, until, waitingOn ?? undefined);
  };

  /** The task as it stands after a call, what of the call is not on it, and how to look for what it waits on. */
  const written = (task: TaskView, fields: TaskFieldsInput, not: readonly string[], watchHint: string) => {
    const notes = [
      ...(not.length ? [`Not written: ${not.join("; ")}.`] : []),
      ...(!not.length && !Object.keys(fields).length && input.later_until === undefined ? ["Nothing to change was given: the task is as it was."] : []),
      ...(fields.waitingOn && task.waitingOn && !task.parkedAt ? [watchHint] : []),
    ];
    return { task: taskForModel(task), ...(notes.length ? { note: notes.join(" ") } : {}) };
  };

  switch (method) {
    case "list_tasks": {
      // A routine reads the list of the conversation it runs for.
      const list = row.kind === "run" ? row.ownerConversation : row.id;
      // Their Gooko sees every assistant's list unless it asks for its own: people ask it about work another assistant
      // holds. Another assistant sees its own unless it asks for every one.
      const everything = isMainId(list) ? input.list !== "mine" : input.list === "all";
      const listed = tasks.list(row.userId, everything ? {} : { list });
      const { places, since } = narrowedTo(input);
      const project = text("project");
      const found = listed
        .filter((task) => !project || task.projectId === project)
        // Finished ones only when they are asked for: they are most of a busy list.
        .filter((task) => (places ? places.includes(task.status.attention) || (places.includes("running") && ctx.atWork(task.id)) : !task.doneAt))
        .map((task) => ({ task, session: ctx.sessionOf(task.id) }))
        .filter(({ task, session }) => since === undefined || lastActive(task, session) >= since);
      const leftOut = listed.length - found.length;
      const names = new Map<string, string>();
      const nameOf = (of: string) => {
        if (!everything) return undefined;
        const name = names.get(of) ?? ctx.listName(of);
        names.set(of, name);
        return name;
      };
      const waiting = input.suggestions === true ? ctx.suggestions.waiting(row.userId, everything ? {} : { list }) : undefined;
      return {
        tasks: found.map(({ task, session }) => listedForModel(task, session, ctx.atWork(task.id), nameOf(task.list))),
        // So that an empty answer is not read as "there are none".
        ...(leftOut > 0 ? { left_out: leftOut } : {}),
        ...(waiting ? { suggestions: waiting.map((s) => suggestionForModel(s, Date.now(), ctx.routineOf(row), nameOf(s.list))) } : {}),
      };
    }
    case "suggest_task": {
      const project = text("project");
      // A routine's words are never its person's.
      const asked = input.asked_by_person === true && row.kind !== "run" ? { ...(project ? { project } : {}) } : undefined;
      return hangSuggestion(ctx, row, ctx.routineOf(row), input, (assistant) => ctx.listOf(row, assistant), asked);
    }
    case "dismiss_suggestion": {
      const suggestion = ctx.suggestions.get(text("id") ?? "");
      const mine = row.kind === "run" ? row.ownerConversation : row.id;
      if (!suggestion || suggestion.userId !== row.userId || (suggestion.list !== mine && !isMainId(mine)))
        throw clientError(`No such suggestion: ${text("id") ?? ""}`, `没有这条建议：${text("id") ?? ""}`, "not_found", WAITING_SUGGESTIONS_HINT);
      if (suggestion.state !== "waiting") return { withdrawn: false, note: `It is no longer waiting (${suggestion.state}).` };
      if (suggestion.asked && !ctx.personStartedTurn(row.id))
        return { withdrawn: false, note: "Your person asked to have this noted: it goes when they start it, remove it or tell you to." };
      ctx.suggestions.withdraw(suggestion.id);
      return { withdrawn: true };
    }
    case "update_task": {
      const target = reachable(text("id") ?? "");
      const { fields: allowed, not } = fieldsOf(input, target);
      const moveTo = text("list");
      const list = moveTo ? ctx.listOf(row, moveTo) : undefined;
      if (list && list !== row.id && !isMainId(row.id))
        throw clientError("Only Gooko moves a task to another assistant’s list", "只有 Gooko 能把任务移到别的助手的列表");
      const fields = { ...allowed, ...(list ? { list } : {}) };
      const task = write(target, fields);
      return written(task, fields, not, WATCH_HINT);
    }
    case "close_task": {
      const task = row.kind === "session" ? own(row.id) : reachable(text("id") ?? "");
      // Delivered is not finished: a task is its person's to close. Their own message has to be what this turn answers.
      if (!ctx.personStartedTurn(row.id)) {
        throw clientError(
          "A task is closed on its person’s own word, in a turn their message started. Show it as ready to close instead (ready_to_close with a done_note).",
          "任务只在本人这一轮亲口说完成时才能关。请改为标记「可完成」（ready_to_close 加 done_note）",
        );
      }
      if (task.id !== row.id && ctx.isBusy(task.id))
        throw clientError(
          "This task is still working. Stop it first (stop_task), or close it once it is done.",
          "这个任务还在进行，请先停止（stop_task），或等它结束后再关闭",
        );
      return { task: taskForModel(tasks.close(task.id, row.id)), closed: true };
    }
    case "update_own_task": {
      const task = own(row.id);
      const { fields, not } = fieldsOf(input, task);
      // A session keeps its own task's standing; whose it is, where it is filed and what it is called stay its assistant's.
      const { title: _title, needsKind: _needs, needsText: _needsText, ...allowed } = fields;
      const updated = write(task, allowed, ctx.personStartedTurn(row.id) ? "session_person" : "session");
      return written(updated, allowed, not, SESSION_WATCH_HINT);
    }
    case "own_task_standing": {
      const task = own(row.id);
      const stands = text("stands");
      const line = text("line");
      const summary = text("summary");
      if (stands === undefined && summary === undefined) {
        // Asked again: the run went on after what was read of it before.
        tasks.standingRead(task.id, undefined);
        const before = tasks.stoodBefore(task.id);
        return {
          unsaid: tasks.unsaid(task.id) && !ctx.goesOn(row),
          title: task.title,
          ...(task.summary ? { summary: task.summary } : {}),
          ...(before ? { before } : {}),
        };
      }
      const said = STANDS.includes(stands as Stand) && line ? { stands: stands as Stand, line } : undefined;
      const standing = stands === STANDS_AS_BEFORE ? stands : said;
      if (stands !== undefined && !standing) throw new Error(`stands is one of ${STANDS.join(", ")}, with its line, or ${STANDS_AS_BEFORE}`);
      tasks.standingRead(task.id, { ...(standing ? { standing } : {}), ...(summary ? { summary } : {}) });
      return { ok: true };
    }
    default:
      throw new Error(`unknown task method ${method}`);
  }
}
