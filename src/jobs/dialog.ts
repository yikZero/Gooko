// The bridge's background-command methods (`start_job`, `list_jobs`, `stop_job` and those that are no tool of the model), answered for one conversation.
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { clientError } from "../client-errors.ts";
import type { ConversationRow } from "../store.ts";
import { MIN_REDACT_LEN } from "../vault/exec.ts";
import { formatDuration, jobRow, jobView } from "./format.ts";
import type { JobNotify, JobSecret, Jobs } from "./jobs.ts";
import { waitForEnd } from "./wait.ts";

/** The secrets this conversation may inject, by the rules of `run_with_secrets` (src/vault/dialog.ts). */
export type ResolveJobSecrets = (
  names: readonly string[],
) => { readonly ok: true; readonly resolved: readonly JobSecret[] } | { readonly ok: false; readonly missing: readonly string[] };

/** Of the commands whose end the agent knows, how many `list_jobs` still lists. */
const ENDED_LISTED = 5;

const NOTIFY = new Set<JobNotify>(["on_complete", "on_failure", "none"]);

export function handleJobDialog(
  jobs: Jobs,
  row: ConversationRow,
  method: string,
  input: Record<string, unknown>,
  resolveSecrets?: ResolveJobSecrets,
  now = Date.now(),
): unknown {
  const text = (key: string) => (typeof input[key] === "string" ? (input[key] as string) : "");
  switch (method) {
    case "start_job": {
      const minutes = typeof input.timeout_minutes === "number" && Number.isFinite(input.timeout_minutes) ? input.timeout_minutes : undefined;
      const notify = NOTIFY.has(input.notify as JobNotify) ? (input.notify as JobNotify) : undefined;
      const names = Array.isArray(input.secrets) ? input.secrets.filter((name): name is string => typeof name === "string") : [];
      let secrets: readonly JobSecret[] = [];
      if (names.length) {
        if (names.length > 8 || !resolveSecrets) throw clientError("secrets must list 1 to 8 secret names", "secrets 最多列 8 个密钥名");
        const resolved = resolveSecrets(names);
        if (!resolved.ok) {
          throw clientError(
            `Secret(s) not authorized for this conversation: ${resolved.missing.join(", ")}. Call request_secret to ask your person securely.`,
            `这个对话还没获准使用这些密钥：${resolved.missing.join("、")}。请用 request_secret 向对方申请`,
          );
        }
        // run_with_secrets leaves one this short as it is (src/vault/exec.ts): in a log it would stay for days.
        const short = resolved.resolved.filter((s) => s.value.trim().length < MIN_REDACT_LEN).map((s) => s.name);
        if (short.length) {
          throw clientError(
            `Too short to keep out of a log: ${short.join(", ")}. Use run_with_secrets for a command with it.`,
            `这些密钥太短，没法从日志里遮掉：${short.join("、")}。用到它的命令请用 run_with_secrets 运行`,
          );
        }
        secrets = resolved.resolved;
      }
      const job = jobs.run(
        row,
        { command: text("command"), description: text("description"), cwd: text("cwd") || undefined, timeoutMinutes: minutes, notify },
        secrets,
      );
      // The agent has just said the rest itself, and the tool's description says when it hears of the end.
      return { id: job.id, log_path: job.logPath };
    }
    case "start_subagent": {
      const [id, model, thinking] = [text("id") || undefined, text("model") || undefined, text("thinking") || undefined];
      return jobs.subagents.start(row, { description: text("description"), prompt: text("prompt"), id, model, thinking }).then(({ job, joined }) => ({
        id: job.id,
        ...(joined ? { note: "It is still at work and reads this now: one answer comes for both." } : {}),
      }));
    }
    // Not a tool: the bash tool hands over a command that takes long (extensions/bash-to-background.ts).
    case "adopt_job": {
      const number = (key: string) => (typeof input[key] === "number" && Number.isFinite(input[key]) ? (input[key] as number) : undefined);
      const job = jobs.adopt(row, {
        id: text("id"),
        pid: number("pid") ?? 0,
        command: text("command"),
        description: text("description"),
        cwd: text("cwd"),
        startedAt: number("startedAt") ?? now,
        timeoutMs: number("timeoutMs"),
      });
      return job ? { adopted: true, stopsAfter: formatDuration(job.timeoutMs) } : { adopted: false };
    }
    case "list_jobs": {
      const id = text("id");
      if (id) {
        const job = jobs.refresh(jobs.find(row, id));
        const callId = text("callId");
        if (callId)
          jobs.claimForCall(row.id, callId, job.id); // this result shows it
        else if (job.state !== "running") jobs.acknowledge(row.id, [job.id]);
        return jobView(job, now);
      }
      jobs.refreshConversation(row.id);
      const list = jobs.list(row);
      let known = 0;
      const shown = list.filter((job) => job.state === "running" || !job.told || ++known <= ENDED_LISTED);
      // Without what they printed, so leave completion wakes armed until the agent reads the job's output.
      return {
        running: list.filter((job) => job.state === "running").length,
        jobs: shown.map((job) => jobRow(job, now)),
        ...(shown.length < list.length ? { older_ended: list.length - shown.length } : {}),
        ...(list[0] ? { logs: join(dirname(list[0].logPath), "<id>.log") } : {}),
      };
    }
    // Not a tool: `list_jobs` with `wait_seconds` asks this first (extensions/job-tools.ts).
    case "job_wait": {
      const seconds = typeof input.seconds === "number" && Number.isFinite(input.seconds) ? Math.max(0, input.seconds) : 0;
      return waitForEnd(jobs, row, text("id") || undefined, seconds * 1000).then((outcome) => ({ outcome }));
    }
    // Not a tool: asked at the end of every tool call of a running turn (extensions/job-tools.ts).
    case "jobs_ended": {
      const callId = text("callId");
      const news = callId ? jobs.claimForCall(row.id, callId) : undefined;
      return news ? { text: news } : {};
    }
    case "stop_job": {
      const job = jobs.halt(row, text("id"));
      if (job.state === "stopped") return { ...jobRow(job, now), log_path: job.logPath };
      // It had ended by itself: this is where the agent learns how.
      jobs.acknowledge(row.id, [job.id]);
      return jobView(job, now);
    }
    case "job_log_read": {
      const raw = text("path").trim().replace(/^@/, "");
      const readAt = typeof input.readAt === "number" && Number.isFinite(input.readAt) ? input.readAt : undefined;
      const expanded = raw === "~" ? homedir() : raw.startsWith("~/") ? resolve(homedir(), raw.slice(2)) : raw;
      const acknowledged = expanded ? jobs.acknowledgeLogRead(row.id, row.userId, resolve(row.cwd, expanded), readAt) : 0;
      return { acknowledged };
    }
    default:
      throw new Error(`Unknown background command method: ${method}`);
  }
}
