// Gooko's tools that had another name. Conversations from before still hold calls under the old one: they are worded as
// the tool they became (src/shared/gooko-steps.ts, tool-step.ts), and a model that calls one again, out of habit or from
// a routine's own prompt, is told the new name (src/agent/tool-calls.ts). A name here is never given to another tool.

const RENAMED_TOOLS: Readonly<Record<string, string>> = {
  add_session_worktree: "add_worktree",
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
  send_to_session: "send_to_task",
  stop_session: "stop_task",
};

export const OLD_TOOL_NAMES: readonly string[] = Object.keys(RENAMED_TOOLS);

/** What the tool `name` is called now; undefined when it was never renamed. */
export function renamedTool(name: string): string | undefined {
  return Object.hasOwn(RENAMED_TOOLS, name) ? RENAMED_TOOLS[name] : undefined;
}

/** What to tell a model that called tools by their old names: `text` is the tool's name, or a script (`tools.<name>`). */
export function renameNote(text: string): string | undefined {
  const called = OLD_TOOL_NAMES.filter((old) => new RegExp(`(?:^|\\btools\\.)${old}(?!\\w)`).test(text));
  const notes = called.map((old) => `${old} is now called ${RENAMED_TOOLS[old]}, and its fields may have changed too: call ${RENAMED_TOOLS[old]} instead.`);
  return notes.join("\n") || undefined;
}
