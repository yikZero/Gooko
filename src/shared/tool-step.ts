// One tool call as a step of the process: a verb the apps word (running and done), what it acted on, and the kind of
// work it is while it runs. Worked out once, on the server, from the call's whole arguments (the apps get them cut),
// and sent with the call as its `step` (src/protocol.ts). test/tool-summary.test.ts runs test/fixtures/tool-steps.json
// over it; the apps only word a step (apps/desktop/src/components/stepWords.ts, apps/ios/Gooko/Store/ToolStepLabel.swift).

import { describeGookoTool, describeMcp, isGookoTool, mcpTitle, readableTarget } from "./gooko-steps.ts";
import { cut, cutLine } from "./message-format.ts";
import { commandOf, describeShell, elsewhere, type ShellRisk, shellCommands, shellRisks, shortPath } from "./shell-steps.ts";

export type { ShellRisk };

export type RunningToolActivity =
  | "git"
  | "github"
  | "test"
  | "build"
  | "network"
  | "script"
  | "search"
  | "research"
  | "read"
  | "browse"
  | "edit"
  | "command"
  | "browser"
  | "computer"
  | "web"
  | "session"
  | "schedule"
  | "task"
  | "skill"
  | "config"
  | "notify"
  | "ask"
  | "generic";

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value) return undefined;
  if (typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

function firstLine(text: string, maxLen = 120): string {
  const line = text
    .split(/\r?\n/)
    .map((part) => part.trim())
    .find(Boolean);
  return line ? cutLine(line, maxLen) : "";
}

function stringField(record: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const val = record[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return undefined;
}

const NAMED_FIELDS = [
  "summary",
  "title",
  "subject",
  "task",
  "prompt",
  "question",
  "name",
  "key",
  "issueKey",
  "issue_key",
  "pageId",
  "page_id",
  "jql",
  "repo",
  "branch",
  "message",
  "text",
];
const OPAQUE_FIELD = /(id|uuid|token|secret|password|authorization|key|cursor)$/i;

/** Extracts a single quiet summary line from tool arguments so a step's line shows what ran instead of an empty label. */
export function summarizeToolCall(name: string, args: unknown): string | undefined {
  const record = asRecord(args);
  if (!record) {
    if (typeof args === "string" && args.trim()) return firstLine(args);
    return undefined;
  }

  const lower = name.toLowerCase();
  const cmd = stringField(record, ["command", "cmd", "script"]);
  if (cmd) return firstLine(cmd);

  const path = stringField(record, ["path", "file_path", "filePath", "file", "target", "dir", "directory", "cwd"]);
  const pattern = stringField(record, ["pattern", "query", "q", "regex", "glob"]);

  if (pattern && path) return `${firstLine(pattern, 64)} in ${shortPath(path)}`;
  if (pattern) return firstLine(pattern);
  if (path) {
    const offset = typeof record.offset === "number" ? record.offset : typeof record.start_line === "number" ? record.start_line : undefined;
    const limit = typeof record.limit === "number" ? record.limit : undefined;
    const label = lower === "ls" ? path : shortPath(path);
    if (offset != null && limit != null) return limit >= 1 ? `${label}:${offset}-${offset + limit - 1}` : `${label}:${offset}`;
    if (offset != null) return `${label}:${offset}`;
    return label;
  }

  const url = stringField(record, ["url", "href", "uri"]);
  if (url) return firstLine(url);

  const named = stringField(record, NAMED_FIELDS);
  if (named) return firstLine(named);

  // Fall back to the first string field that is not an identifier or a credential, so MCP tools still show useful context.
  for (const key of Object.keys(record).sort()) {
    const val = record[key];
    if (typeof val === "string" && val.trim() && !OPAQUE_FIELD.test(key)) return firstLine(val, 96);
  }
  return undefined;
}

const SESSION_TOOLS = new Set(["create_task", "add_worktree", "send_to_task", "stop_task", "get_assistant", "send_to_assistant", "send_to_member"]);

const SCHEDULE_TOOLS = new Set(["list_schedules", "save_schedule", "delete_schedule", "run_schedule"]);
const TASK_TOOLS = new Set(["list_tasks", "get_task", "update_task", "close_task", "suggest_task", "dismiss_suggestion"]);
const SKILL_TOOLS = new Set(["save_skill", "delete_skill"]);
const CONFIG_TOOLS = new Set(["save_user_context", "save_assistant", "get_project", "note_project", "save_project"]);

/** Scripts and tools a package manager runs: `pnpm test:unit`, `yarn jest`. */
const TEST_SCRIPTS = new Set(["test", "verify", "check", "lint", "jest", "vitest", "playwright", "eslint"]);
const BUILD_SCRIPTS = new Set(["build", "install", "ci", "typecheck", "tsc"]);

const classifyShellActivity = (line: string): RunningToolActivity => activityOf(shellCommands(line)[0] ?? "");

/** Whether a command line builds, tests or installs something: the work that takes a whole computer. */
export const runsBuildOrTests = (line: string): boolean => shellCommands(line).some((command) => ["test", "build"].includes(activityOf(command)));

function activityOf(command: string): RunningToolActivity {
  const [first = "", ...words] = command.toLowerCase().split(/\s+/);
  if (!first) return "command";
  const { head: cmd, rest } = commandOf(first, words);

  if (cmd === "git") return "git";
  if (cmd === "gh") return "github";
  if (cmd === "pytest" || cmd === "vitest" || cmd === "jest" || cmd === "playwright" || cmd === "eslint" || cmd === "detox" || cmd === "maestro") return "test";
  if (cmd === "xcodebuild") {
    return rest.includes("test") || rest.includes("test-without-building") ? "test" : "build";
  }
  if (cmd === "swift" || cmd === "cargo" || cmd === "go") {
    if (rest[0] === "test") return "test";
    if (rest[0] === "build" || rest[0] === "run") return "build";
  }
  if (cmd === "pnpm" || cmd === "npm" || cmd === "yarn" || cmd === "bun") {
    const runs = (scripts: ReadonlySet<string>) => rest.some((p) => scripts.has(p.split(":")[0]!));
    if (runs(TEST_SCRIPTS)) return "test";
    if (runs(BUILD_SCRIPTS)) return "build";
  }
  if (cmd === "node" && (rest.includes("--test") || rest.some((p) => p.startsWith("test")))) return "test";
  if (cmd.startsWith("python") && rest[0] === "-m" && rest[1] === "pytest") return "test";
  if ((cmd === "expo" || cmd === "react-native") && rest.some((p) => /^(run|build)[:-]/.test(p))) return "build";
  if (cmd === "gradle" || cmd === "gradlew") return rest.some((p) => p.includes("test")) ? "test" : "build";
  if (cmd === "tsc" || cmd === "vite" || cmd === "make" || cmd === "cmake" || cmd === "ninja" || cmd === "pod") return "build";
  if (
    cmd === "rg" ||
    cmd === "grep" ||
    cmd === "egrep" ||
    cmd === "fgrep" ||
    cmd === "ag" ||
    cmd === "ack" ||
    cmd === "fd" ||
    cmd === "find" ||
    cmd === "mdfind"
  ) {
    return "search";
  }
  if (cmd === "ls" || cmd === "tree" || cmd === "pwd") return "browse";
  if (cmd === "cat" || cmd === "head" || cmd === "tail" || cmd === "stat" || cmd === "wc" || cmd === "file" || cmd === "du" || cmd === "df" || cmd === "less") {
    return "read";
  }
  if (cmd === "sed") return rest.some((p) => p === "-i" || p.startsWith("-i")) ? "edit" : "read";
  if (cmd === "curl" || cmd === "wget" || cmd === "http" || cmd === "ssh" || cmd === "scp" || cmd === "rsync") return "network";
  if (
    cmd.startsWith("python") ||
    cmd === "node" ||
    cmd === "tsx" ||
    cmd === "ruby" ||
    cmd === "jq" ||
    cmd === "sqlite3" ||
    cmd === "awk" ||
    cmd === "perl" ||
    first.startsWith("./")
  ) {
    return "script";
  }
  return "command";
}

/** A tool that works on another computer (extensions/machine-tools.ts) does what the local one of its name does. */
const localTool = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .replace(/^machine_/, "");

/** Maps a running tool call (name + args) to a human-friendly live activity instead of raw technical names like "bash". */
export function classifyRunningToolActivity(name: string, args: unknown): RunningToolActivity {
  const lower = localTool(name);
  const extractCmd = () => {
    const record = asRecord(args);
    if (record) return stringField(record, ["command", "cmd", "script"]) ?? "";
    return typeof args === "string" ? args : "";
  };

  if (
    lower === "bash" ||
    lower === "shell" ||
    lower === "exec" ||
    lower === "run_with_secrets" ||
    lower.endsWith("_bash") ||
    lower.includes("command") ||
    lower.includes("terminal")
  ) {
    return classifyShellActivity(extractCmd());
  }
  if (lower === "read") return "read";
  if (lower === "ls") return "browse";
  if (lower === "edit" || lower === "write" || lower === "copy") return "edit";
  if (lower === "start_subagent") return "research";
  if (lower === "grep" || lower === "find" || lower === "glob") return "search";
  if (lower === "ask_user" || lower === "request_secret") return "ask";
  if (lower === "notify_user" || lower === "report_problem" || lower === "mark_time_sensitive") return "notify";
  if (SESSION_TOOLS.has(lower)) return "session";
  if (SCHEDULE_TOOLS.has(lower)) return "schedule";
  if (TASK_TOOLS.has(lower)) return "task";
  if (SKILL_TOOLS.has(lower)) return "skill";
  if (CONFIG_TOOLS.has(lower)) return "config";
  if (lower.includes("browser")) return "browser";
  if (lower.includes("computer")) return "computer";
  // The guesses below are for tools that are not Gooko's: `list_reminders` browses no folder.
  if (isGookoTool(lower)) return "generic";
  if (lower.includes("write_") || lower.includes("edit_") || lower.includes("replace") || lower.includes("patch")) return "edit";
  if (lower.includes("search")) return "search";
  if (lower.includes("web") || lower.includes("fetch") || lower.includes("http") || lower.includes("url")) return "web";
  if (lower.includes("read_") || lower.includes("file")) return "read";
  if (lower.includes("list_")) return "browse";
  return "generic";
}

/** What one step did, as a verb the interface words (running and done) plus a target. `say` shows the target alone. */
export type StepVerb =
  | "say"
  | "read"
  | "search"
  | "list"
  | "edit"
  | "write"
  | "run"
  | "script"
  | "findTool"
  | "checkSession"
  | "createSession"
  | "addWorktree"
  | "messageSession"
  | "stopSession"
  | "requestUpdate"
  | "followPr"
  | "unfollowPr"
  | "checkAssistant"
  | "messageAssistant"
  | "messageMember"
  | "recall"
  | "designAvatars"
  | "setIdentity"
  | "setAvatar"
  | "saveAssistant"
  | "listTasks"
  | "saveTask"
  | "closeTask"
  | "suggestTask"
  | "dismissSuggestion"
  | "listRoutines"
  | "saveRoutine"
  | "deleteRoutine"
  | "runRoutine"
  | "startJob"
  | "checkJobs"
  | "waitJobs"
  | "stopJob"
  | "checkRuns"
  | "checkRun"
  | "notify"
  | "markTimeSensitive"
  | "ask"
  | "checkProject"
  | "updateProject"
  | "saveProject"
  | "saveSkill"
  | "deleteSkill"
  | "updateUserContext"
  | "requestSecret"
  | "listSecrets"
  | "listMcp"
  | "saveMcp"
  | "listReminders"
  | "saveReminder"
  | "deleteReminder"
  | "listEvents"
  | "saveEvent"
  | "deleteEvent"
  | "listShortcuts"
  | "runShortcut"
  | "browser"
  | "computer"
  | "listActions"
  | "mcp"
  | "tool";

/** What a target's id names: the client shows the name it knows (a session's title…) and falls back to the id. */
export type StepRef = "session" | "assistant" | "project" | "routine";

/** Adjacent steps of the same group are shown as one row. Commands, edits and failures never merge. */
export type StepGroup = "read" | "search" | "list";

export interface ToolStepLabel {
  readonly verb: StepVerb;
  readonly target?: string;
  /** Where it was done, said around the target ("Searched docs for tileUrl"): what a search went through, the computer a command ran on. */
  readonly where?: string;
  /** The target is an id of this kind. */
  readonly ref?: StepRef;
  /** The target is a name or a query, shown in quotes. */
  readonly quote?: boolean;
  /** Said before the target: an MCP server and what of it ("Slack · channels"), or an unknown tool's name. */
  readonly subject?: string;
  readonly group?: StepGroup;
  /** Preparation the owner need not see once it worked: looking up a tool. */
  readonly minor?: boolean;
  /** What a command does that neither a description nor a count of steps must hide (deleting, pushing, ending processes). */
  readonly risks?: readonly ShellRisk[];
}

const SHELL_NAMES = new Set(["bash", "shell", "exec", "powershell", "run_with_secrets"]);

/** One quiet line for a tool call: a verb and what it acted on, with the raw command left for the expanded view. */
export function describeToolStep(name: string, args: unknown): ToolStepLabel {
  const lower = name.trim().toLowerCase();
  const record = asRecord(args);
  const path = record ? stringField(record, ["path", "file_path", "filePath", "file", "dir", "directory"]) : undefined;

  if (lower.startsWith("machine_") && record) return describeMachineStep(lower, record);
  if (SHELL_NAMES.has(lower) || lower.endsWith("_bash")) {
    const command = record ? (stringField(record, ["command", "cmd", "script"]) ?? "") : typeof args === "string" ? args : "";
    const said = record ? stringField(record, ["description"]) : undefined;
    // Neither a description nor the number of steps hides a command that deletes, pushes or kills. Without a description
    // the line is the command itself: the apps say its risks among others, where it does not show.
    const label: ToolStepLabel = said ? { verb: "say", target: firstLine(said, 96) } : describeShell(command);
    const risks = shellRisks(command);
    return risks.length ? { ...label, risks } : label;
  }
  if (lower === "codemode") {
    const source = typeof args === "string" ? args : record ? (stringField(record, ["code", "script", "source", "input"]) ?? "") : "";
    const called = [...new Set([...source.matchAll(/\btools\.([A-Za-z0-9_$]+)\s*\(/g)].map((match) => mcpTitle(match[1]!) ?? match[1]!))];
    if (called.length === 0) return { verb: "script" };
    return { verb: "script", target: cut(called.slice(0, 3).join("、") + (called.length > 3 ? ` +${called.length - 3}` : ""), 96) };
  }
  if (lower === "tool_search") {
    const query = record ? stringField(record, ["query", "q", "pattern", "name"]) : undefined;
    return { verb: "findTool", ...(query ? { target: query } : {}), minor: true };
  }
  if (lower === "read") return { verb: "read", target: summarizeToolCall(name, args), group: "read" };
  if (lower === "ls") return { verb: "list", target: path ? shortPath(path) : ".", group: "list" };
  if (lower === "grep" || lower === "find" || lower === "glob") {
    const pattern = record && stringField(record, ["pattern", "query", "q", "regex", "glob"]);
    const where = shortPath(path ?? (record && stringField(record, ["target", "cwd"])) ?? "");
    if (pattern) return { verb: "search", target: firstLine(pattern, 64), ...(elsewhere(where) ? { where } : {}), group: "search" };
    return { verb: "search", target: summarizeToolCall(name, args), group: "search" };
  }
  if (lower === "edit") return { verb: "edit", target: path ? shortPath(path) : undefined };
  if (lower === "write") return { verb: "write", target: path ? shortPath(path) : undefined };

  if (lower === "start_job") {
    // Its description does not hide what the command deletes, pushes or kills, as with bash.
    const label = describeGookoTool(lower, record)!;
    const risks = shellRisks(record ? (stringField(record, ["command"]) ?? "") : "");
    return risks.length ? { ...label, risks } : label;
  }
  // With no questions it takes its cards back: nothing was asked.
  if (lower === "ask_user" && Array.isArray(record?.questions) && record.questions.length === 0) return { verb: "ask", minor: true };
  if (lower === "list_jobs" && Number(record?.wait_seconds) > 0) return { verb: "waitJobs" };
  return describeGookoTool(lower, record) ?? describeMcp(name.trim(), record) ?? { verb: "tool", subject: name.trim(), ...readableTarget(record) };
}

/** The step of the local tool, with the computer it is on said first. It joins no group: that would hide where it was. */
function describeMachineStep(name: string, record: Record<string, unknown>): ToolStepLabel {
  const machine = stringField(record, ["machine"]) ?? "?";
  if (name === "machine_copy") {
    const [from, to] = ["source", "destination"].map((key) => shortPath(stringField(record, [key]) ?? "?"));
    return { verb: "say", target: record.direction === "from_machine" ? `${machine}: ${from} → ${to}` : `${from} → ${machine}: ${to}` };
  }
  const { group: _group, target, ...label } = describeToolStep(localTool(name), record);
  // What says where already says it of this computer.
  if (label.where) return { ...label, target, where: `${machine}: ${label.where}` };
  return { ...label, target: target ? `${machine}: ${target}` : machine };
}

/** A step as it goes to the apps with its tool call: the label, and what kind of work it is while it runs. */
export interface ToolStep extends ToolStepLabel {
  /** Said over a closed process block while this call runs alone ("Running tests…"). */
  readonly activity: RunningToolActivity;
}

/**
 * The step of a call the model is still writing, once what it has written names it: what the command is for, the file.
 * Read from the arguments that are whole, which are all but the last. Never with risks, as those are told from the whole
 * command; undefined while nothing in it says which step it is.
 */
export function stepBeingWritten(name: string, written: unknown): ToolStep | undefined {
  const known = asRecord(written);
  const whole = known && Object.fromEntries(Object.entries(known).slice(0, -1));
  if (!whole || (name.startsWith("machine_") && !("machine" in whole))) return undefined;
  const { risks: _, ...step } = toolStepOf(name, whole);
  // A target that is there without any arguments stands for one that is still to come.
  return step.target && step.target !== toolStepOf(name, {}).target ? step : undefined;
}

/** The longest target or subject sent: the apps show 60 characters of a target, and a merged row a few of them. */
const MAX_STEP_TEXT = 240;

/** The step of one tool call, from its name and its whole arguments. Never throws: arguments come from the model. */
export function toolStepOf(name: string, args: unknown): ToolStep {
  let label: ToolStepLabel;
  let activity: RunningToolActivity;
  try {
    label = describeToolStep(name, args);
    activity = classifyRunningToolActivity(name, args);
  } catch {
    label = { verb: "tool", subject: name.trim() };
    activity = "generic";
  }
  return {
    verb: label.verb,
    ...(label.target ? { target: cut(label.target, MAX_STEP_TEXT) } : {}),
    ...(label.where ? { where: cut(label.where, MAX_STEP_TEXT) } : {}),
    ...(label.ref ? { ref: label.ref } : {}),
    ...(label.quote ? { quote: true } : {}),
    ...(label.subject ? { subject: cut(label.subject, MAX_STEP_TEXT) } : {}),
    ...(label.group ? { group: label.group } : {}),
    ...(label.minor ? { minor: true } : {}),
    ...(label.risks?.length ? { risks: label.risks } : {}),
    activity,
  };
}
