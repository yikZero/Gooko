// Everything a conversation's Pi may ask the server for through the bridge (`host`, extensions/host.ts): who may ask, which
// part of the server answers, and the tool that asks. The server refuses by this table (src/gooko/dialog.ts), the
// bridge registers tools that agree with it (test/bridge-methods.test.ts). A new bridge tool is one line here plus its handler.

/** A conversation as the bridge sees it: its kind. */
export type BridgeAudience = "main" | "assistant" | "session" | "run";

/** Which handler answers (src/gooko/dialog.ts hands the call over). */
export type BridgeArea = "core" | "automation" | "secrets" | "routines" | "mcp" | "avatar" | "memory" | "jobs" | "room" | "tasks" | "macApps" | "machines";

export interface BridgeMethodSpec {
  readonly for: readonly BridgeAudience[];
  readonly area: BridgeArea;
  /** The tool that asks, when it is not named like the method (per audience when it differs); `false`: the bridge asks by itself. */
  readonly tool?: string | false | Partial<Record<BridgeAudience, string>>;
  /** Changes files or runs commands, as `edit` and `bash` do: a run that used it is worth checking (extensions/settle-check.ts). */
  readonly changesFiles?: true;
  /** Changes the shared setup, which is the owner's (docs/multi-user.md §0.1). */
  readonly ownerOnly?: true;
  /** The field that names a project: another person's is not there for this conversation. */
  readonly namesProject?: "id" | "project";
}

const MAIN = ["main"] as const;
const ASSISTANTS = ["main", "assistant"] as const;
const SESSION = ["session"] as const;
const RUN = ["run"] as const;
/** The person's own conversations: their assistants and coding sessions. */
const INTERACTIVE = ["main", "assistant", "session"] as const;
/** Every conversation. */
const WORKING = ["main", "assistant", "session", "run"] as const;

export const BRIDGE_METHODS = {
  // What the bridge asks for by itself, around a turn.
  // Every turn: the skills turned off, a session's other folders, an assistant's prompt sections (src/gooko/dialog.ts).
  context: { for: WORKING, area: "core", tool: false },
  // A coding session reads the project notes added while it ran (src/gooko/dialog-projects.ts).
  notes: { for: INTERACTIVE, area: "core", tool: false },
  wake_claim: { for: INTERACTIVE, area: "core", tool: false },
  client_context: { for: INTERACTIVE, area: "core", tool: false },

  // Assistants and what they hand out.
  save_user_context: { for: MAIN, area: "core" },
  save_assistant: { for: MAIN, area: "core" },
  set_identity: { for: MAIN, area: "core" },
  send_to_member: { for: MAIN, area: "core" },
  get_assistant: { for: ASSISTANTS, area: "core" },
  send_to_assistant: { for: ASSISTANTS, area: "core" },
  // A session tells an assistant what it has to act on: a note that wakes it, not a turn the session leads.
  notify_assistant: { for: SESSION, area: "core", tool: "send_to_assistant" },
  save_skill: { for: ASSISTANTS, area: "core" },
  delete_skill: { for: ASSISTANTS, area: "core" },
  ask_user: { for: INTERACTIVE, area: "core" },
  request_update: { for: ASSISTANTS, area: "core", ownerOnly: true },
  mark_time_sensitive: { for: ASSISTANTS, area: "core" },

  // Coding sessions and projects.
  create_task: { for: ASSISTANTS, area: "core", namesProject: "project" },
  // One task in full: its session is read, so it is answered with them.
  get_task: { for: [...ASSISTANTS, ...RUN], area: "core" },
  send_to_task: { for: ASSISTANTS, area: "core" },
  stop_task: { for: ASSISTANTS, area: "core" },
  get_project: { for: WORKING, area: "core", namesProject: "id" },
  save_project: { for: INTERACTIVE, area: "core", tool: { session: "update_project" }, namesProject: "id" },
  note_project: { for: INTERACTIVE, area: "core", namesProject: "id" },
  add_own_worktree: { for: SESSION, area: "core", tool: "add_worktree" },
  // Following the session's PR (src/sessions/pr-follow.ts): only when its person asked; the bridge asks for the state
  // by itself after a PR is opened, to know whether to ask them.
  follow_pr: { for: SESSION, area: "core" },
  unfollow_pr: { for: SESSION, area: "core" },
  // Whether to check a run before it settles, and on which model (extensions/settle-check.ts): asked at each settle.
  settle_check: { for: SESSION, area: "core", tool: false },

  // Tasks: an assistant's list, and a session's own task.
  list_tasks: { for: [...ASSISTANTS, ...RUN], area: "tasks" },
  update_task: { for: ASSISTANTS, area: "tasks" },
  close_task: { for: INTERACTIVE, area: "tasks" },
  update_own_task: { for: SESSION, area: "tasks", tool: "update_task" },
  // Whether a session's task says why it stops, and what its closing message says (extensions/task-standing.ts).
  own_task_standing: { for: SESSION, area: "tasks", tool: false },
  suggest_task: { for: [...ASSISTANTS, ...RUN], area: "tasks", namesProject: "project" },
  dismiss_suggestion: { for: [...ASSISTANTS, ...RUN], area: "tasks" },

  // Routines.
  list_schedules: { for: [...ASSISTANTS, ...RUN], area: "routines" },
  save_schedule: { for: ASSISTANTS, area: "routines", namesProject: "project" },
  delete_schedule: { for: ASSISTANTS, area: "routines" },
  run_schedule: { for: ASSISTANTS, area: "routines" },
  routine_deliveries: { for: ASSISTANTS, area: "routines", tool: false },
  notify_user: { for: RUN, area: "routines" },
  report_problem: { for: RUN, area: "routines" },

  // Memory.
  recall_history: { for: ASSISTANTS, area: "memory", namesProject: "project" },
  read_history: { for: ASSISTANTS, area: "memory" },
  // A task looks into its own conversation only: no field names another.
  recall_own_history: { for: SESSION, area: "memory", tool: "recall_history" },
  read_own_history: { for: SESSION, area: "memory", tool: "read_history" },
  memory_recall: { for: ASSISTANTS, area: "memory", tool: false },
  // Whether its person lets it note things down unasked: asked around a compaction, which files notes too.
  memory_capture: { for: ASSISTANTS, area: "core", tool: false },
  dream: { for: ASSISTANTS, area: "memory", tool: false },
  dream_report: { for: ASSISTANTS, area: "memory", tool: false },

  // Background commands: they outlive the turn and wake the conversation, which a run is not there for.
  start_job: { for: INTERACTIVE, area: "jobs", changesFiles: true },
  // Not an assistant's: it hands work out as a task.
  start_subagent: { for: SESSION, area: "jobs" },
  list_jobs: { for: INTERACTIVE, area: "jobs" },
  stop_job: { for: INTERACTIVE, area: "jobs" },
  job_wait: { for: INTERACTIVE, area: "jobs", tool: false },
  jobs_ended: { for: INTERACTIVE, area: "jobs", tool: false },
  job_log_read: { for: INTERACTIVE, area: "jobs", tool: false },
  adopt_job: { for: INTERACTIVE, area: "jobs", tool: false },
  // Before a build or test run starts (src/jobs/room.ts). Not a run's, which has a time budget.
  command_room: { for: INTERACTIVE, area: "room", tool: false },

  // Secrets: a routine uses what its person gave it and cannot ask for more.
  list_secrets: { for: WORKING, area: "secrets" },
  run_with_secrets: { for: WORKING, area: "secrets", changesFiles: true },
  request_secret: { for: INTERACTIVE, area: "secrets" },

  // MCP servers and the assistant's avatar.
  // `probe: true` connects every server and puts sign-in cards in front of the person.
  list_mcp_servers: { for: ASSISTANTS, area: "mcp" },
  save_mcp_server: { for: ASSISTANTS, area: "mcp" },
  draw_avatar: { for: ASSISTANTS, area: "avatar" },
  set_assistant_avatar: { for: ASSISTANTS, area: "avatar" },

  // The managed browser and the computer (Settings decide per kind of conversation, on every call).
  browser_list_tools: { for: WORKING, area: "automation" },
  browser_call: { for: WORKING, area: "automation" },
  computer_list_tools: { for: WORKING, area: "automation" },
  computer_call: { for: WORKING, area: "automation" },

  // Reminders, Calendar and Shortcuts of the host Mac: the owner's, whose Mac account they are in. Off until the owner turns one
  // on, per kind of conversation, checked on every call; what deletes or reaches others asks them first (src/mac-apps).
  list_reminders: { for: WORKING, area: "macApps", ownerOnly: true },
  save_reminder: { for: WORKING, area: "macApps", ownerOnly: true },
  delete_reminder: { for: INTERACTIVE, area: "macApps", ownerOnly: true },
  list_calendar_events: { for: WORKING, area: "macApps", ownerOnly: true },
  save_calendar_event: { for: WORKING, area: "macApps", ownerOnly: true },
  delete_calendar_event: { for: INTERACTIVE, area: "macApps", ownerOnly: true },
  list_shortcuts: { for: WORKING, area: "macApps", ownerOnly: true },
  run_shortcut: { for: WORKING, area: "macApps", ownerOnly: true },

  // Another computer of the person's, once they let their agents in there (src/machines). Not for a background run,
  // which nobody watches.
  machine_path: { for: INTERACTIVE, area: "machines", tool: false },
  machine_bash: { for: INTERACTIVE, area: "machines", changesFiles: true },
  machine_read: { for: INTERACTIVE, area: "machines" },
  machine_write: { for: INTERACTIVE, area: "machines", changesFiles: true },
  machine_edit: { for: INTERACTIVE, area: "machines", changesFiles: true },
  machine_copy: { for: INTERACTIVE, area: "machines", changesFiles: true },
} as const satisfies Record<string, BridgeMethodSpec>;

const specs: Readonly<Record<string, BridgeMethodSpec>> = BRIDGE_METHODS;

export function bridgeMethod(method: string): BridgeMethodSpec | undefined {
  return Object.hasOwn(specs, method) ? specs[method] : undefined;
}

/** Why `audience` may not ask for `method`, in words its model can act on. */
export function bridgeRefusal(method: string, spec: BridgeMethodSpec, audience: BridgeAudience): string {
  if (audience === "run") return `${method} is not allowed in a background routine`;
  const only = (...audiences: BridgeAudience[]) => spec.for.every((a) => audiences.includes(a));
  if (only("main")) return `${method} is only for Gooko's main conversation`;
  if (only("session")) return `${method} is only for coding sessions`;
  if (only("run")) return `${method} is only for background runs`;
  return `${method} is only for Gooko's assistants`;
}

/** The tool that asks for `method` in `audience`'s conversations; undefined when the bridge asks by itself. */
export function bridgeToolName(method: string, spec: BridgeMethodSpec, audience: BridgeAudience): string | undefined {
  if (spec.tool === false) return undefined;
  if (typeof spec.tool === "object") return spec.tool[audience] ?? method;
  return spec.tool ?? method;
}

/** The bridge tools `audience` has, by name. */
export function bridgeTools(audience: BridgeAudience): string[] {
  return Object.entries(specs).flatMap(([method, spec]) => (spec.for.includes(audience) ? (bridgeToolName(method, spec, audience) ?? []) : []));
}

const namesWhere = (keep: (spec: BridgeMethodSpec) => boolean): ReadonlySet<string> =>
  new Set(Object.entries(specs).flatMap(([method, spec]) => (keep(spec) ? spec.for.flatMap((audience) => bridgeToolName(method, spec, audience) ?? []) : [])));

/** Bridge tools that change files or run commands (any audience's name for them). */
export const CHANGING_BRIDGE_TOOLS: ReadonlySet<string> = namesWhere((spec) => spec.changesFiles === true);
