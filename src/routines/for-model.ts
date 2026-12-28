// A routine and its runs as an assistant reads them: named as `save_schedule` takes them, with times it can read, and only
// what is set.

import type { ScheduleInfo, ScheduleRunInfo } from "../protocol.ts";
import { cut } from "../shared/message-format.ts";
import { plainPreview } from "../shared/plain-preview.ts";
import { DEFAULT_ROUTINE_TIMEOUT_MINUTES } from "../store-format.ts";
import { localIso } from "../time-zone.ts";
import { hasEnded } from "./cron.ts";

/** Everything of a routine but its prompt and script, which with a few routines outgrow what one tool result may carry. */
export function scheduleForModel(schedule: ScheduleInfo, task?: string): Record<string, unknown> {
  const time = (ms: number | null | undefined) => (ms ? localIso(ms, schedule.timezone) : undefined);
  const ended = hasEnded(schedule);
  const { model, thinking, project, assistant } = schedule;
  const said = {
    id: schedule.id,
    name: schedule.name,
    description: schedule.description,
    enabled: schedule.enabled,
    ended,
    kind: schedule.kind,
    builtin: Boolean(schedule.builtin),
    cron_expr: schedule.cronExpr,
    run_at: time(schedule.runAt),
    until: time(schedule.untilAt),
    timezone: schedule.kind === "cron" ? schedule.timezone : undefined,
    task,
    project,
    assistant,
    model,
    thinking,
    delivery: schedule.delivery,
    notify_limit: schedule.notifyLimit,
    time_sensitive: schedule.timeSensitive,
    secrets: schedule.secrets,
    timeout_minutes: schedule.timeoutMinutes === DEFAULT_ROUTINE_TIMEOUT_MINUTES ? undefined : schedule.timeoutMinutes,
    next_run: time(schedule.nextRunAt),
    last_run: time(schedule.lastRunAt),
    last_status: schedule.lastStatus,
    last_summary: schedule.lastSummary && cut(plainPreview(schedule.lastSummary), 120),
  };
  return Object.fromEntries(Object.entries(said).filter(([key, value]) => value || (key === "enabled" && !ended)));
}

/** One run: how it went, and by whom it was started. Its result and steps come with that run alone. */
export function runForModel(run: ScheduleRunInfo, timezone: string): Record<string, unknown> {
  const time = (ms: number) => localIso(ms, timezone);
  return {
    run: run.id,
    status: run.status,
    started: time(run.startedAt),
    // A run that caught up, or waited for another, started after it was due.
    ...(run.scheduledAt && run.startedAt - run.scheduledAt > 60_000 ? { due: time(run.scheduledAt) } : {}),
    ...(run.finishedAt ? { seconds: Math.round((run.finishedAt - run.startedAt) / 1000) } : {}),
    ...(run.manual ? { by_hand: true } : {}),
    ...(run.notified ? { notified: true } : {}),
    ...(run.summary ? { summary: cut(plainPreview(run.summary), 200) } : {}),
  };
}

/** What a run did: what it said and which tools it called, with errors (no tool output otherwise). */
export function describeSteps(entries: readonly { entry: unknown }[]): string[] {
  const steps: string[] = [];
  for (const { entry } of entries) {
    const message = (entry as { type?: string; message?: { role?: string; content?: unknown; isError?: boolean; toolName?: string } }).message;
    if (!message) continue;
    const parts = Array.isArray(message.content) ? (message.content as { type?: string; text?: string; name?: string; arguments?: unknown }[]) : [];
    if (message.role === "assistant") {
      for (const part of parts) {
        if (part.type === "text" && part.text?.trim()) steps.push(`said: ${cut(part.text.trim(), 400)}`);
        if (part.type === "toolCall") steps.push(`called ${part.name}: ${cut(JSON.stringify(part.arguments ?? {}), 200)}`);
      }
    } else if (message.role === "toolResult" && message.isError) {
      const text = parts.map((part) => part.text ?? "").join(" ");
      steps.push(`${message.toolName ?? "tool"} failed: ${cut(text.trim(), 300)}`);
    }
  }
  return steps;
}
