// What was stored before a tool, an argument or a line changed is written once as today's code writes it, so that the
// readers know one shape: no table of old tool names, no second key, no hidden to-do line.
import type { DatabaseSync } from "node:sqlite";
import type { Migration } from "../store-migrations.ts";

type Fields = Readonly<Record<string, unknown>>;

/** What each tool is called now. The others that are gone (`save_action`…) became none, and show under their own name. */
const TOOLS: Readonly<Record<string, string>> = {
  add_session_worktree: "add_worktree",
  archive_session: "close_task",
  create_session: "create_task",
  get_assistant_digest: "get_assistant",
  get_session_digest: "get_task",
  job_status: "list_jobs",
  list_available_secrets: "list_secrets",
  list_sessions: "list_tasks",
  notify_owner: "notify_user",
  report_routine_issue: "report_problem",
  routine_run: "list_schedules",
  routine_runs: "list_schedules",
  save_task: "update_task",
  send_to_session: "send_to_task",
  stop_session: "stop_task",
  subagent: "start_subagent",
};

/** By a tool's name now: its arguments that were called something else. */
const ARGUMENTS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  close_task: { session: "id", task: "id" },
  get_assistant: { assistant: "id" },
  get_project: { project: "id" },
  get_task: { session: "id" },
  note_project: { project: "id" },
  save_project: { project: "id" },
  send_to_assistant: { assistant: "id" },
  send_to_member: { member: "name" },
  send_to_task: { session: "id" },
  set_assistant_avatar: { target: "id" },
  start_subagent: { label: "description" },
  stop_task: { session: "id" },
  update_task: { task: "id" },
};

const isFields = (value: unknown): value is Fields => Boolean(value) && typeof value === "object" && !Array.isArray(value);
/** `change` of each item that has fields; anything else stays. */
const each = (list: unknown, change: (item: Fields) => Fields): unknown =>
  Array.isArray(list) ? list.map((item) => (isFields(item) ? change(item) : item)) : list;

/** What a table has for a word out of the data, which may be one every object has (`constructor`). */
const of = <T>(table: Readonly<Record<string, T>>, word: string): T | undefined => (Object.hasOwn(table, word) ? table[word] : undefined);

/** The same fields in the same order under their new names; one whose new name is taken keeps its own. */
const renamed = (fields: Fields, names: Readonly<Record<string, string>>): Fields =>
  Object.fromEntries(
    Object.entries(fields).map(([key, value]) => {
      const now = of(names, key);
      return [now && !Object.hasOwn(fields, now) ? now : key, value];
    }),
  );

const IN_SCRIPT = new RegExp(`\\btools\\.(${Object.keys(TOOLS).join("|")})(?!\\w)`, "g");

function argumentsNow(tool: string, args: unknown): unknown {
  if (!isFields(args)) return args;
  if (tool === "codemode" && typeof args.code === "string") return { ...args, code: args.code.replace(IN_SCRIPT, (_, name: string) => `tools.${TOOLS[name]}`) };
  if (tool === "ask_user") return { ...args, questions: each(args.questions, (one) => renamed(one, { multiSelect: "multi_select" })) };
  return renamed(args, of(ARGUMENTS, tool) ?? {});
}

/** A call the model made, or a script. */
function callNow(call: Fields): Fields {
  if (typeof call.name !== "string") return call;
  const name = of(TOOLS, call.name) ?? call.name;
  return { ...call, name, ...("arguments" in call ? { arguments: argumentsNow(name, call.arguments) } : {}) };
}

const TODO = /\n?[ \t]*<!--gooko:todo([^\n]*?)-->\s*$/;
/** As wide as `wrap_up` takes a todo: 48 columns, of which a Chinese character or an emoji is two. */
const TODO_COLUMNS = 48;

function fitted(text: string): string {
  const columns = (chars: readonly string[]) => chars.reduce((sum, char) => sum + ((char.codePointAt(0) ?? 0) >= 0x1100 ? 2 : 1), 0);
  const chars = [...text];
  if (columns(chars) <= TODO_COLUMNS) return text;
  while (columns(chars) > TODO_COLUMNS - 2) chars.pop();
  return `${chars.join("").trimEnd()}…`;
}

/** A reply whose hidden last line said what its person has to do next says it with a `wrap_up` call of its own. */
function todoNow(content: unknown, callId: string): unknown {
  const blocks: readonly unknown[] = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : [];
  const at = blocks.findLastIndex((block) => isFields(block) && block.type === "text" && typeof block.text === "string" && TODO.test(block.text));
  if (at < 0) return content;
  const block = blocks[at] as { readonly text: string };
  const todo = TODO.exec(block.text)![1]!.replace(/\s+/g, " ").trim();
  const said = blocks.with(at, { ...block, text: block.text.replace(TODO, "") });
  // Beside other calls the turn went on: what it said there was not its last word.
  if (!todo || /^none$/i.test(todo) || blocks.some((one) => isFields(one) && one.type === "toolCall")) return said;
  return [...said, { type: "toolCall", id: callId, name: "wrap_up", arguments: { todo: fitted(todo) } }];
}

function resultNow(message: Fields): Fields {
  const { toolCalls, ...details } = message.toolName === "subagent" && isFields(message.details) ? message.details : {};
  const own = Array.isArray(toolCalls) && toolCalls.length > 0;
  // What a subagent did was kept in its result's details; a script's calls are beside them, and read from there.
  const nested = own
    ? { complete: true, calls: toolCalls.map((call: Fields, index) => ({ ...call, id: `${message.toolCallId}/sub-${index + 1}` })) }
    : message.nestedCalls;
  return {
    ...message,
    ...(typeof message.toolName === "string" ? { toolName: of(TOOLS, message.toolName) ?? message.toolName } : {}),
    ...(own ? { details } : {}),
    ...(isFields(nested) ? { nestedCalls: { ...nested, calls: each(nested.calls, callNow) } } : {}),
  };
}

function messageNow(message: Fields, entryId: string): Fields {
  if (message.role === "toolResult") return resultNow(message);
  const called = each(message.content, (block) => (block.type === "toolCall" ? callNow(block) : block));
  return { ...message, content: todoNow(called, `todo-${entryId}`) };
}

/** What a notice quotes of such replies loses the line, wherever it stands in it and where the quote was cut within it. */
function withoutTodos(value: unknown): unknown {
  if (typeof value === "string") return value.replace(/\s*<!--gooko:(?:todo[^\n]*?-->|[^\n]*…$)/gm, "");
  if (Array.isArray(value)) return value.map(withoutTodos);
  return isFields(value) ? Object.fromEntries(Object.entries(value).map(([key, one]) => [key, withoutTodos(one)])) : value;
}

function entryNow(entry: Fields, entryId: string): Fields {
  if (entry.customType === "gooko-notes") return withoutTodos(entry) as Fields;
  return isFields(entry.message) ? { ...entry, message: messageNow(entry.message, entryId) } : entry;
}

function entriesNow(db: DatabaseSync): void {
  const changed: [string, number][] = [];
  const rows = db.prepare("SELECT rowid AS id, entry_id, entry FROM entries WHERE role IN ('assistant', 'toolResult') OR custom_type = 'gooko-notes'");
  for (const row of rows.iterate() as Iterable<{ id: number; entry_id: string; entry: string }>) {
    const entry = JSON.parse(row.entry) as Fields;
    const now = JSON.stringify(entryNow(entry, row.entry_id));
    if (now !== JSON.stringify(entry)) changed.push([now, row.id]);
  }
  const set = db.prepare("UPDATE entries SET entry = ? WHERE rowid = ?");
  for (const row of changed) set.run(...row);
}

/** A session made before sessions kept a list of their worktrees gets its own on it, in the repository its project's others are in. */
function worktreesNow(db: DatabaseSync): void {
  db.exec(`
    UPDATE conversations SET workspaces = (
      SELECT json_array(json_object(
        'repo', json_extract(w.value, '$.repo'), 'name', json_extract(w.value, '$.name'), 'path', conversations.cwd,
        'git', json('true'), 'worktree', json('true'), 'branch', conversations.branch,
        'base', coalesce(conversations.base, json_extract(w.value, '$.base'), 'HEAD'), 'primary', json('true')))
      FROM conversations other, json_each(other.workspaces) w
      WHERE other.project = conversations.project AND json_extract(w.value, '$.primary') AND json_extract(w.value, '$.worktree')
      LIMIT 1)
    WHERE kind = 'session' AND branch IS NOT NULL AND workspaces IS NULL`);
}

/** What is kept of following a session's PRs says which its person chose and which they turned down: with neither said, those it had looked at. */
function followStatesNow(db: DatabaseSync): void {
  const set = db.prepare("UPDATE kv SET v = ? WHERE k = ?");
  for (const { k, v } of db.prepare("SELECT k, v FROM kv WHERE k LIKE 'pr-follow:%'").all() as { k: string; v: string }[]) {
    const { off: _off, pendingRound, ...state } = JSON.parse(v) as Fields & { prs?: Fields };
    const on = state.on === true;
    const seen = Object.keys(state.prs ?? {});
    const chosen = on && seen.length > 0 && !state.approved ? { approved: seen } : {};
    set.run(JSON.stringify({ ...state, ...(on && pendingRound ? { pendingRound } : {}), ...chosen, on, declined: state.declined ?? (on ? [] : seen) }), k);
  }
}

function up(db: DatabaseSync): void {
  entriesNow(db);
  worktreesNow(db);
  followStatesNow(db);
  // The apps keep the entries they were sent: they ask for them anew.
  db.exec("INSERT INTO kv (k, v) VALUES ('history_generation', 'one-shape') ON CONFLICT (k) DO UPDATE SET v = excluded.v");
}

export const migration: Migration = { version: 21, name: "what is stored has one shape", up };
