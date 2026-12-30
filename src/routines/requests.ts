// What the apps ask about routines: listing, saving, running and switching them, their runs, and what they may use.

import { clientError, invalidParams } from "../client-errors.ts";
import type { Answers, RequestCall } from "../gooko/answers.ts";
import type { GookoRequestContext } from "../gooko/requests.ts";
import { log } from "../log.ts";
import type { ScheduleDelivery, ScheduleInfo, ScheduleKind } from "../protocol.ts";
import { humanizeGookoUris } from "../shared/gooko-uri.ts";
import { plainPreview } from "../shared/plain-preview.ts";
import { localizeBuiltinSchedule } from "./builtins.ts";
import { clearRoutineFailureStreak, hasEnded, lastAmiss, upcomingRuns } from "./scheduler.ts";
import { allowRoutineSecrets, refreshRoutineSecretNotices, withMissingSecrets } from "./secrets.ts";

/** When a listed routine runs next, for a paused one when it would: the apps list them in this order, those that never will last. */
const nextOf = (schedule: ScheduleInfo): number => schedule.upcoming?.[0] ?? schedule.nextRunAt ?? Number.MAX_SAFE_INTEGER;

export function routineAnswers(ctx: GookoRequestContext, { client }: RequestCall): Answers<"routines"> {
  /** As the apps list it. */
  const listed = (schedule: ScheduleInfo): ScheduleInfo => {
    const amiss = lastAmiss(schedule);
    return {
      ...withMissingSecrets(ctx, localizeBuiltinSchedule(schedule, client.language)),
      upcoming: upcomingRuns(schedule),
      ...(schedule.lastSummary ? { lastSummary: plainPreview(schedule.lastSummary) } : {}),
      ...(amiss ? { lastAmiss: amiss } : {}),
      ...(hasEnded(schedule) ? { ended: true } : {}),
    };
  };
  return {
    "schedules.list": () => {
      return {
        schedules: ctx.store
          .listSchedules()
          .filter((s) => s.userId === client.userId)
          .map(listed)
          .sort((a, b) => nextOf(a) - nextOf(b)),
      };
    },
    "schedules.save": ({ typed, str, bool, strings, need }) => {
      const schedule = ctx.saveSchedule({
        id: str("id"),
        userId: client.userId,
        name: need("name"),
        description: str("description"),
        enabled: bool("enabled"),
        kind: need("kind") as ScheduleKind,
        cronExpr: str("cronExpr"),
        runAt: typed("runAt", "number"),
        untilAt: typed("untilAt", "number"),
        timezone: str("timezone"),
        project: str("projectId"),
        assistant: str("assistantId"),
        prompt: str("prompt") ?? "",
        precheckScript: str("precheckScript"),
        model: str("model"),
        thinking: str("thinking"),
        delivery: str("delivery") as ScheduleDelivery | undefined,
        timeoutMinutes: typed("timeoutMinutes", "number"),
        notifyLimit: typed("notifyLimit", "number"),
        timeSensitive: bool("timeSensitive"),
        secrets: strings("secrets"),
      });
      refreshRoutineSecretNotices(ctx, client.userId);
      return { schedule: listed(schedule) };
    },
    "schedules.secrets.allow": ({ strings, need }) => {
      const names = strings("names");
      if (!names?.length) throw invalidParams("names is required");
      const updated = allowRoutineSecrets(ctx, need("id"), names);
      return { schedule: listed(updated) };
    },
    "schedules.setEnabled": ({ bool, need }) => {
      // Only the switch: a stale copy of the rest (secrets, prompt) in another window cannot ride along.
      const existing = ctx.store.getSchedule(need("id"));
      if (!existing) throw clientError("Scheduled task not found", "找不到这个定时任务", "not_found");
      const saved = ctx.saveSchedule({ ...existing, enabled: bool("enabled") === true });
      return { schedule: listed(saved) };
    },
    "schedules.delete": ({ need }) => {
      const id = need("id");
      const gone = ctx.store.getSchedule(id)?.editedIn;
      if (!ctx.store.deleteSchedule(id)) throw clientError(`Scheduled task not found: ${id}`, `找不到这个定时任务：${id}`, "not_found");
      clearRoutineFailureStreak(ctx.store, id);
      refreshRoutineSecretNotices(ctx, client.userId, gone);
      return { deleted: id };
    },
    "schedules.run": async ({ bool, need }) => {
      const id = need("id");
      if (bool("precheckOnly")) return await ctx.scheduler.runPrecheckOnly(id, client.language);
      const job = ctx.scheduler.runNow(id);
      if (bool("wait")) return await job;
      void job.catch((error) => log.error("routine", "a run failed", { routine: id, error }));
      return { started: true, id };
    },
    "schedules.runs.list": ({ typed, need }) => {
      const id = need("id");
      const limit = typed("limit", "number");
      // A row says it on a line; one run's detail has the text as it was written.
      return { runs: ctx.store.listScheduleRuns(id, limit ?? 20).map((run) => (run.summary ? { ...run, summary: plainPreview(run.summary) } : run)) };
    },
    "schedules.runs.listRecent": ({ typed }) => ({ runs: ctx.store.scheduleHistory(client.userId, typed("since", "number") ?? 0) }),
    "schedules.runs.get": ({ typed }) => {
      const run = ctx.store.getScheduleRun(typed("runId", "number") as number);
      if (!run) throw clientError("Run record not found", "找不到这条运行记录", "not_found");
      return { run: run.result ? { ...run, result: humanizeGookoUris(run.result) } : run };
    },
  };
}
