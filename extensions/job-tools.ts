// Pi bridge tools for background commands (src/jobs/jobs.ts): the server runs them, so they outlive the turn, this Pi
// process and Gooko's restarts, and their end wakes the conversation.
import type { ExtensionAPI, ExtensionContext, ToolResultEvent } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { ToolResultGiven } from "../src/agent/tool-calls.ts";
import { MAX_WAIT_SECONDS, type WaitOutcome } from "../src/jobs/wait.ts";
import { waitForRoom } from "./command-room.ts";
import { defineTool } from "./define-tool.ts";
import { askUntil, type HostCall, type JsonWrap } from "./host.ts";
import { formatModelRef, resolveModel } from "./request-model.ts";

const JOB_LOG = /(?:^|\/)jobs\/[^/]+\/job_[0-9a-f]+\.log$/;

/**
 * Tells a running turn what ended meanwhile, at the end of its next tool result: told only once idle, the model has
 * long read the log by itself and starts a turn to say so. The server marks it told once a reply follows that result.
 */
export function tellEndedJobs(pi: Pick<ExtensionAPI, "on">, host: HostCall): void {
  pi.on("tool_result", async (event, ctx) => {
    // A codemode script's own calls: their results are the script's, not the model's.
    if (event.parentToolCallId !== undefined || event.toolCallId.includes("/")) return undefined;
    if (ctx.signal?.aborted) return undefined; // stopped: no reply reads this result
    // It ends the turn, so no reply reads it either: the message that tells the news once idle would say it again.
    if ((event as ToolResultGiven).terminate) return undefined;
    const log = readToItsEnd(event);
    if (log) await host("job_log_read", { path: log, readAt: Date.now() }).catch(() => undefined);
    const news = await host<{ text?: string }>("jobs_ended", { callId: event.toolCallId }).catch(() => undefined);
    if (!news?.text) return undefined;
    const { structuredContent } = event;
    return { content: [...event.content, { type: "text" as const, text: news.text }], ...(structuredContent === undefined ? {} : { structuredContent }) };
  });
}

/** The log of a background command that `read` showed whole: what it says needs no telling. */
function readToItsEnd(event: ToolResultEvent): string | undefined {
  if (event.isError || event.toolName !== "read") return undefined;
  const input = event.input as { path?: unknown; limit?: unknown } | undefined;
  const truncated = (event.details as { truncation?: { truncated?: boolean } } | undefined)?.truncation?.truncated === true;
  if (typeof input?.path !== "string" || input.limit !== undefined || truncated) return undefined;
  const path = input.path.trim();
  return JOB_LOG.test(path) ? path : undefined;
}

/** Holds the call until a job ends, a message for the model comes in, or the time is up; what to tell it then. */
async function wait(host: HostCall, ctx: ExtensionContext, id: string | undefined, seconds: number, signal?: AbortSignal): Promise<string | undefined> {
  const startedAt = Date.now();
  const got = await askUntil(
    (stop) => host<{ outcome?: WaitOutcome; error?: string }>("job_wait", { id, seconds: Math.min(seconds, MAX_WAIT_SECONDS) }, stop),
    { signal, steered: () => ctx.hasPendingMessages() },
  );
  if (!got)
    return "Stopped waiting: a message for you came in. If you do not see it yet, end your turn with one short line, no summary: you get it next. Answer it before you wait again.";
  const outcome = got.answer;
  if (outcome?.error) throw new Error(outcome.error);
  if (outcome?.outcome === "none") return "Nothing to wait for: nothing that tells you its end is running.";
  if (outcome?.outcome !== "limit") return undefined;
  return `Nothing ended in ${Math.round((Date.now() - startedAt) / 1000)} seconds. End your turn and say what you are waiting for: you get a message when it ends.`;
}

/** Only a session's (src/shared/bridge-methods.ts): an assistant hands work out as a task. */
export function createSubagentTool(pi: Pick<ExtensionAPI, "getThinkingLevel">, host: HostCall, json: JsonWrap) {
  return defineTool({
    name: "start_subagent",
    description:
      "Hand one question about the code or other files to a subagent and get on with your work. It starts with an empty context and can only read and search files (no shell, no web), and its last message comes back to you by itself: with your next tool result while you work, else in a message that starts you again. " +
      "Use it when an answer takes reading a lot of which you need only the conclusion (how something works across many files), and for a review by someone who did not write the change. Independent questions go to several at once, at most 8 at a time. " +
      "Look it up yourself when a few reads or one search will do: every subagent starts from nothing. Do not do meanwhile what you handed out. With nothing else to do, end your turn, or wait with list_jobs; stop_job stops one.",
    parameters: Type.Object({
      description: Type.String({ description: "What it looks into, in 3 to 6 words, shown to your person (e.g. 'Review the sign-in change')" }),
      prompt: Type.String({
        description:
          "All it needs to know, as it sees nothing of this conversation: the question, where to look (paths), what you know already, and what to report. What only a command shows (a diff, a log), write to a file for it first",
      }),
      id: Type.Optional(
        Type.String({ description: "The id of an earlier start_subagent, to ask that one more: it still knows what it read. One at work reads it at once" }),
      ),
      model: Type.Optional(
        Type.String({
          description: "provider/id of another model, only when your person or a skill names one (default: yours; one asked again keeps its own)",
        }),
      ),
    }),
    async execute(_id, { model, ...params }, _signal, _onUpdate, ctx) {
      const found = model?.trim() ? resolveModel(ctx.modelRegistry, model) : undefined;
      if (found && !found.ok) throw new Error(found.error);
      const use = found?.model ?? (params.id ? undefined : ctx.model);
      return json(await host("start_subagent", { ...params, ...(use ? { model: formatModelRef(use), thinking: pi.getThinkingLevel() } : {}) }));
    },
  });
}

export function createJobTools(host: HostCall, json: JsonWrap) {
  return [
    defineTool({
      name: "start_job",
      description:
        "Run a shell command in the background and get on with other work, or end your turn: for builds, test suites, installs, downloads or anything that takes more than a minute or two, and for a dev server or watcher you leave running (notify: none). " +
        "Returns at once with its id and log_path; its output goes to that file as it comes (read it with read). When it ends you are told its exit code and last lines: with your next tool result if you are still working, else in a message. " +
        "It runs like bash (same shell, environment and folder), outlives this turn and Gooko's restarts, and is stopped at its time limit, by stop_job, or when this conversation is archived. " +
        "A command that needs secrets this conversation may use names them in `secrets`, as run_with_secrets does (for one longer than its 5 minutes): they are in its environment, and its log shows them redacted. " +
        "Use bash for anything quick. To wait for something (a deploy, a dev server getting ready, a line in another job's log; not the CI of a task's pull request, which Gooko reads itself: it wakes you when you follow the PR and a check fails, and else tells whoever the task is with), start a job whose command loops until it happens or has failed, then end your turn (the message that it ended starts you again) or, for a few minutes at most, wait with list_jobs. Not for commands that wait for input.",
      parameters: Type.Object({
        // First: a model writes them in this order, and its person sees what a long command is for while it is written.
        description: Type.String({ description: "What it does in a few words, shown to your person (e.g. 'Run the test suite')" }),
        command: Type.String({ description: "Shell command (bash -c), as you would give bash" }),
        cwd: Type.Optional(Type.String({ description: "Folder to run it in (default: your working folder)" })),
        timeout_minutes: Type.Optional(Type.Number({ description: "Stopped after this many minutes (default 30, at most 480)" })),
        secrets: Type.Optional(
          Type.Array(Type.String(), {
            maxItems: 8,
            description: "Exact names of authorized secrets to put in its environment (as run_with_secrets; list_secrets shows them)",
          }),
        ),
        notify: Type.Optional(
          Type.Union([Type.Literal("on_complete"), Type.Literal("on_failure"), Type.Literal("none")], {
            description: "When its end wakes you: on_complete (default), on_failure (non-zero exit, time limit, lost), none (check with list_jobs)",
          }),
        ),
      }),
      async execute(_id, params, signal, onUpdate, ctx) {
        // Not a dev server or watcher, which is there to stay.
        if ((params.notify ?? "on_complete") === "on_complete")
          await waitForRoom(host, params.command, { signal, steered: () => ctx.hasPendingMessages(), onUpdate });
        return json(await host("start_job", params));
      },
    }),
    defineTool({
      name: "list_jobs",
      description:
        "Background commands and subagents started in this conversation: without id, one line each for those running and the last that ended; with id, that one in full: its command, times and last lines of output (a subagent: its answer). Use it when your person asks, or for a notify: none command; for one that notifies you, there is no need to check. " +
        "When nothing is left to do without a result that should come within minutes, call it alone with wait_seconds: it returns as soon as a job ends or your person writes. Never sleep in bash or loop over a log for that.",
      parameters: Type.Object({
        id: Type.Optional(Type.String({ description: "The id of the job, from when it was started or from list_jobs" })),
        wait_seconds: Type.Optional(Type.Number({ description: `Wait up to this long for a job to end (at most ${MAX_WAIT_SECONDS})` })),
      }),
      async execute(callId, { id, wait_seconds: seconds }, signal, _onUpdate, ctx) {
        const note = seconds && seconds > 0 ? await wait(host, ctx, id, seconds, signal) : undefined;
        const status = await host<Record<string, unknown>>("list_jobs", { id, ...(callId.includes("/") ? {} : { callId }) });
        return json(note ? { note, ...status } : status);
      },
    }),
    defineTool({
      name: "stop_job",
      description:
        "Stop a running background command and everything it started, or a subagent. Its log stays: read its log_path if you need what it printed or said.",
      parameters: Type.Object({
        id: Type.String({ description: "The id of the job, from when it was started or from list_jobs" }),
      }),
      async execute(_id, params) {
        return json(await host("stop_job", params));
      },
    }),
  ];
}
