// Bridge dialog methods about routines: managing them (main any, a specialist its own), reading their runs, a run's
// notify_user, and posting finished results into the conversation they are delivered to.

import { clientError, idHint } from "../client-errors.ts";
import type { GookoDialogContext } from "../gooko/dialog.ts";
import type { RoutineIssueCategory } from "../gooko/helpers.ts";
import { log } from "../log.ts";
import { mainOf } from "../people.ts";
import type { ScheduleDelivery, ScheduleInfo, ScheduleKind } from "../protocol.ts";
import { pushEvent } from "../push/notice.ts";
import type { TimeSensitiveSource } from "../push/routing.ts";
import { judgedRefusal, takeJudgedTimeSensitive, timeSensitiveReason } from "../push/time-sensitive.ts";
import { scheduleChanges } from "../receipt-changes.ts";
import { personLanguage } from "../reply-language.ts";
import { loadPersonSettings, settingsFor } from "../settings.ts";
import { cut } from "../shared/message-format.ts";
import { FOR_PERSON } from "../shared/receipts.ts";
import type { ConversationRow } from "../store.ts";
import { hangSuggestion, noSuchTask } from "../tasks/dialog.ts";
import { hasEnded } from "./cron.ts";
import { describeSteps, runForModel, scheduleForModel } from "./for-model.ts";
import { holdNote } from "./held.ts";
import { endForModel, type RunEnd, runOverNote } from "./run.ts";
import { clearRoutineFailureStreak } from "./scheduler.ts";
import { missingRoutineSecrets, refreshRoutineSecretNotices } from "./secrets.ts";

const ROUTINE_ISSUE_CATEGORIES: ReadonlySet<RoutineIssueCategory> = new Set(["auth", "env", "upstream", "ambiguous", "budget"]);

const clock = (ms: number) =>
  new Intl.DateTimeFormat("sv-SE", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(ms).replace(/^(\d+)-(\d+)/, "$1/$2");

/** How long a run started by hand holds the turn that started it: what is over by then is its answer, the rest is told later. */
const RUN_HOLD_MS = 20_000;

export async function handleRoutineDialog(
  ctx: GookoDialogContext,
  row: ConversationRow,
  selfSlug: string | undefined,
  method: string,
  input: Record<string, unknown>,
  /** The list of an assistant named by its id or name, for a suggestion that is another's work. */
  listOf: (assistant: string) => string = (assistant) => {
    throw clientError(`No such assistant: ${assistant}`, `没有这个助手：${assistant}`, "not_found");
  },
): Promise<unknown> {
  const text = (key: string, required = true) => {
    const value = input[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (required) throw new Error(`${key} is required`);
    return undefined;
  };
  /** The routines this conversation sees and manages: main all of its person's, a specialist only its own. */
  const visible = () => ctx.store.listSchedules().filter((s) => s.userId === row.userId && (!selfSlug || s.assistant === selfSlug));
  /** One of those by its id; `hint`: what else the caller may have meant by a wrong one. */
  const owned = (id: string, hint = ""): ScheduleInfo => {
    const existing = ctx.store.getSchedule(id);
    if (!existing || existing.userId !== row.userId)
      throw clientError(`No such scheduled task: ${id}`, `没有这个定时任务：${id}`, "not_found", `${idHint(visible(), "list_schedules lists them.")}${hint}`);
    if (selfSlug && existing.assistant !== selfSlug)
      throw clientError(`This scheduled task does not belong to this assistant: ${id}`, `这个定时任务不属于当前助手：${id}`);
    return existing;
  };

  switch (method) {
    case "notify_user": {
      if (row.kind !== "run") throw new Error("notify_user is only for background routines");
      const active = ctx.activeRuns.get(row.id);
      // The work the finding comes with, hung out for the person to add as a task. Said beside the answer and never in
      // its way: it is hung out whether or not the note itself goes (a routine that does not notify, a day's limit reached).
      const suggesting = { suggestions: ctx.store.suggestions, takesSuggestions: (id: string) => settingsFor(ctx.home, id).suggestions.enabled };
      const hang = (): { suggestion?: Record<string, unknown> } => {
        if (!input.suggestion || typeof input.suggestion !== "object" || Array.isArray(input.suggestion)) return {};
        try {
          return { suggestion: hangSuggestion(suggesting, row, active?.schedule.id, input.suggestion as Record<string, unknown>, listOf) };
        } catch (error) {
          return { suggestion: { suggested: false, reason: error instanceof Error ? error.message : String(error) } };
        }
      };
      if (active && active.schedule.delivery !== "findings") {
        return { notified: false, note: "This routine does not notify: put the report in your final reply.", ...hang() };
      }
      // Everything the call can be refused for is checked before anything is written: a call sent again after a
      // refusal does not find its own suggestion already there.
      const title = cut(text("title")!, 120);
      const body = cut(text("body")!, 4000);
      if (input.time_sensitive === true && !active?.schedule.timeSensitive) timeSensitiveReason(input);
      const carried = hang();
      const limit = active?.schedule.notifyLimit;
      if (active && limit && ctx.store.countScheduleNotified(active.schedule.id, new Date().setHours(0, 0, 0, 0)) >= limit) {
        // Not sent, not lost: the morning brief reads what was held (src/routines/held.ts).
        holdNote(ctx.home, row.userId, { routine: active.schedule.name, title, body });
        return {
          notified: false,
          note: `This routine has sent its ${limit} note(s) for today, so this one was not sent. It is kept for the morning brief; do not send it again or count it as told.`,
          ...carried,
        };
      }
      // `wake` was `urgent` before: what is running now may still say so.
      const wake = input.wake === true || input.urgent === true;
      // How loud is apart from waking: agreed when its person asked to hear from this routine at once, else the run's own call.
      let timeSensitive: TimeSensitiveSource | undefined = active?.schedule.timeSensitive ? "agreed" : undefined;
      let downgraded: string | undefined;
      if (!timeSensitive && input.time_sensitive === true) {
        timeSensitiveReason(input);
        const grant = takeJudgedTimeSensitive(ctx.home, ctx.store, row.userId);
        if (grant.granted) timeSensitive = "judged";
        else downgraded = judgedRefusal(grant.why);
      }
      if (active) {
        active.notified = true;
        active.notifyTitle = title;
        active.notifyBody = body;
      }
      const label = active?.schedule.name ?? row.title;
      const target = active ? ctx.routineTargetConversation(active.schedule) : mainOf(row.userId);
      const suggestionId = typeof carried.suggestion?.id === "string" ? carried.suggestion.id : undefined;
      ctx.noteTo(target, row.id, `${title}\n${body}`, {
        wake,
        urgent: wake,
        priority: wake ? "action" : "info",
        details: { kind: "routine", routine: label, ...(suggestionId ? { suggestionId } : {}) },
      });
      if (ctx.store.setUnread(target, true)) ctx.host.listChanged();
      // A finding that wakes the target conversation reaches the person with its reply, once it settles; one that does
      // not is pushed here. An emergency is pushed here at once either way (the woken reply then follows as usual).
      if (!wake || timeSensitive) {
        const event = pushEvent({ home: ctx.home, store: ctx.store }, row.userId, target, {
          title: label,
          body: title ? `${title}: ${body}` : body,
          kind: "routine",
          ...(timeSensitive ? { timeSensitive } : {}),
        });
        void ctx.push?.notify(event).catch(() => undefined);
      }
      return { notified: true, ...(timeSensitive ? { time_sensitive: true } : {}), ...(downgraded ? { note: downgraded } : {}), ...carried };
    }
    case "report_problem": {
      if (row.kind !== "run") throw new Error("report_problem is only for background routines");
      const rawCategory = text("category")!;
      if (!ROUTINE_ISSUE_CATEGORIES.has(rawCategory as RoutineIssueCategory)) {
        throw new Error("category must be one of auth, env, upstream, ambiguous, budget");
      }
      const category = rawCategory as RoutineIssueCategory;
      const summary = cut(text("summary")!, 500);
      const rawEvidence = text("evidence", false);
      const evidence = rawEvidence ? cut(rawEvidence, 2000) : undefined;
      const retryable = input.retryable !== false;
      const active = ctx.activeRuns.get(row.id);
      if (!active) return { recorded: false, reason: "this run has already ended" };
      active.blocked = { category, summary, ...(evidence ? { evidence } : {}), retryable };
      return { recorded: true, status: "blocked", category, retryable, cursorCommitted: false };
    }
    case "list_schedules": {
      if (row.kind === "run" && !ctx.activeRuns.has(row.id)) {
        throw clientError("This routine run has already ended", "这次定时任务运行已经结束", "conflict");
      }
      const onHold = loadPersonSettings(ctx.home, row.userId).routinesPaused;
      const paused = onHold
        ? { all_paused: "Your person has put all scheduled tasks on hold (Settings → Schedules): none runs on its own until they resume." }
        : {};
      if (input.run !== undefined) {
        const run = typeof input.run === "number" ? ctx.store.getScheduleRun(input.run) : undefined;
        if (!run)
          throw clientError(
            `No such run: ${String(input.run)}`,
            `没有这次运行：${String(input.run)}`,
            "not_found",
            "list_schedules with a routine's id lists its runs.",
          );
        const schedule = owned(run.scheduleId);
        return {
          routine: schedule.id,
          name: schedule.name,
          ...runForModel(run, schedule.timezone),
          ...(run.result ? { result: run.result } : {}),
          steps: run.conversationId ? describeSteps(ctx.store.entries(run.conversationId, 120)) : [],
        };
      }
      const id = text("id", false);
      if (id) {
        const schedule = owned(id);
        const limit = typeof input.limit === "number" ? Math.max(1, Math.min(30, Math.floor(input.limit))) : 5;
        return {
          schedule: {
            ...scheduleForModel(schedule, ctx.store.scheduleTask(id)),
            prompt: schedule.prompt,
            ...(schedule.precheckScript ? { precheck_script: schedule.precheckScript } : {}),
          },
          runs: ctx.store.listScheduleRuns(id, limit).map((run) => runForModel(run, schedule.timezone)),
          ...paused,
        };
      }
      const all = visible();
      const listed = input.ended === true ? all : all.filter((s) => !hasEnded(s));
      return {
        schedules: listed.map((s) => scheduleForModel(s, ctx.store.scheduleTask(s.id))),
        ...(listed.length < all.length ? { ended: `${all.length - listed.length} more that will not run again: ended: true lists them too` } : {}),
        ...paused,
      };
    }
    case "save_schedule": {
      const id = text("id", false);
      // An id that names none is a mistake: making a routine of it would leave the one that was meant as it is, beside a copy.
      const existing = id ? owned(id, " To make a new one, leave id out.") : undefined;
      const pickStr = (key: string, fallback?: string) => {
        if (input[key] === undefined) return fallback;
        if (typeof input[key] !== "string") throw new Error(`${key} must be a string`);
        return input[key] as string;
      };
      const pickNum = (key: string, fallback?: number) => {
        if (input[key] === undefined) return fallback;
        if (typeof input[key] !== "number") throw new Error(`${key} must be a number`);
        return input[key] as number;
      };
      const pickTime = (key: "run_at" | "until", fallback?: number) => {
        const raw = input[key];
        if (raw === undefined) return fallback;
        if (typeof raw === "number") {
          if (!Number.isFinite(raw)) throw new Error(`${key} must be a finite epoch ms or ISO-8601 timestamp`);
          return raw;
        }
        if (typeof raw === "string") {
          const parsed = Date.parse(raw.trim());
          if (!Number.isFinite(parsed)) throw new Error(`${key} is not a valid ISO-8601 timestamp: ${raw}`);
          return parsed;
        }
        throw new Error(`${key} must be an epoch ms number or ISO-8601 string`);
      };
      const kind = (pickStr("kind", existing?.kind) ?? "cron") as ScheduleKind;
      // The task a follow-up is about: one of this person's that is still
      // open; "none" lets go of it. Checked before anything is saved.
      const taskArg = pickStr("task")?.trim();
      let taskId: string | null | undefined;
      if (taskArg === "" || taskArg === "none") taskId = null;
      else if (taskArg !== undefined) {
        const task = ctx.tasks.get(taskArg);
        if (!task || task.userId !== row.userId) throw noSuchTask(taskArg);
        if (task.doneAt) throw new Error(`task ${taskArg} is finished: a follow-up about it has nothing to bring back`);
        if (kind !== "watch") throw new Error("task goes with kind 'watch': a follow-up brings what it finds back to that task");
        taskId = task.id;
      }
      // An assistant says its person asked to hear from it at once; with their time-sensitive switch off, only they can
      // say so (in the app), else it would be a way around the switch and the daily cap.
      const wantsTimeSensitive = input.time_sensitive === true && !existing?.timeSensitive;
      const timeSensitiveRefused = wantsTimeSensitive && !loadPersonSettings(ctx.home, row.userId).aiTimeSensitive;
      const taskBefore = existing && ctx.store.scheduleTask(existing.id);
      const schedule = ctx.saveSchedule({
        id,
        userId: row.userId,
        name: pickStr("name", existing?.name) ?? "",
        description: pickStr("description", existing?.description),
        enabled: typeof input.enabled === "boolean" ? input.enabled : (existing?.enabled ?? true),
        kind,
        cronExpr: pickStr("cron_expr", existing?.cronExpr),
        runAt: pickTime("run_at", existing?.runAt),
        untilAt: pickTime("until", existing?.untilAt),
        timezone: pickStr("timezone", existing?.timezone),
        project: pickStr("project", existing?.project),
        // Specialist assistants always own the schedules they create or update.
        assistant: selfSlug ?? pickStr("assistant", existing?.assistant),
        prompt: pickStr("prompt", existing?.prompt) ?? "",
        precheckScript: pickStr("precheck_script", existing?.precheckScript),
        model: pickStr("model", existing?.model),
        thinking: pickStr("thinking", existing?.thinking),
        delivery: (pickStr("delivery", existing?.delivery) ?? "findings") as ScheduleDelivery,
        timeoutMinutes: pickNum("timeout_minutes", existing?.timeoutMinutes),
        notifyLimit: pickNum("notify_limit", existing?.notifyLimit),
        timeSensitive: typeof input.time_sensitive === "boolean" && !timeSensitiveRefused ? input.time_sensitive : existing?.timeSensitive,
        // Which secrets a routine may use is the owner's call, made in the app: an agent never changes them.
        secrets: existing?.secrets,
      });
      ctx.store.setScheduleEditedIn(schedule.id, row.id);
      // Only a follow-up is about a task: one made into another kind lets go of it.
      if (taskId !== undefined || schedule.kind !== "watch") ctx.store.setScheduleTask(schedule.id, schedule.kind === "watch" ? (taskId ?? null) : null);
      const task = ctx.store.scheduleTask(schedule.id);
      refreshRoutineSecretNotices(ctx, row.userId, existing?.editedIn);
      const missing = missingRoutineSecrets(schedule, ctx.secrets.knownPermanentNames());
      const notes: string[] = [];
      if (schedule.kind !== "manual" && loadPersonSettings(ctx.home, row.userId).routinesPaused) {
        notes.push("Your person has put all scheduled tasks on hold (Settings → Schedules): this one will not run on its own until they resume. Tell them.");
      }
      if (missing.length) {
        notes.push(
          `It names saved secrets it is not allowed to use (${missing.join(", ")}): your person allows them from the notice in this conversation or in Settings → Schedules, or call request_secret with schedule="${schedule.id}".`,
        );
      }
      if (timeSensitiveRefused) {
        notes.push(
          "It is not time-sensitive: your person has turned off time-sensitive notifications from assistants. They can make it time-sensitive themselves in Settings → Schedules.",
        );
      }
      if (task)
        notes.push(
          `What it finds, or that nothing came by its last day, is written on task ${task} as its to-do (which brings the task back if it was set aside); finishing or removing the task turns it off.`,
        );
      return {
        schedule: scheduleForModel(schedule, task),
        ...(missing.length ? { missing_secrets: missing } : {}),
        note: notes.length ? `Saved. ${notes.join(" ")}` : "Saved. Your person can view or adjust it anytime in Settings → Schedules.",
        [FOR_PERSON]: { changes: scheduleChanges(existing, schedule, { before: taskBefore, after: task }) },
      };
    }
    case "delete_schedule": {
      const id = owned(text("id")!).id;
      ctx.store.deleteSchedule(id);
      clearRoutineFailureStreak(ctx.store, id);
      refreshRoutineSecretNotices(ctx, row.userId, row.id);
      return { deleted: id };
    }
    case "run_schedule": {
      const schedule = owned(text("id")!);
      const checking = input.precheck_only === true;
      // Runs go one at a time: one that waits for others is not over in a moment.
      const queued = !checking && ctx.scheduler.active().length > 0;
      const run: Promise<RunEnd> = checking ? ctx.scheduler.runPrecheckOnly(schedule.id) : ctx.scheduler.runNow(schedule.id);
      const held = Promise.withResolvers<undefined>();
      const timer = setTimeout(held.resolve, queued ? 0 : RUN_HOLD_MS, undefined);
      const outcome = await Promise.race([run, held.promise]).finally(() => clearTimeout(timer));
      if (outcome) return endForModel(outcome);
      const here = ctx.routineTargetConversation(schedule) === row.id;
      const tell = (ended: RunEnd) =>
        ctx.noteTo(row.id, `run-now:${schedule.id}`, runOverNote(schedule, ended, here, personLanguage(ctx.home, ctx.store, row.userId)), {
          wake: true,
          details: { kind: "routine", routine: schedule.name },
        });
      void run
        .catch((error: unknown): RunEnd => ({ runId: 0, status: "error", summary: error instanceof Error ? error.message : String(error) }))
        .then(tell)
        .catch((error: unknown) => log.error("routine", "its end did not reach who started it", { routine: schedule.id, conversation: row.id, error }));
      return {
        started: true,
        note: `${queued ? "It waits for the runs before it: they go one at a time." : "It is running."} You get a message here when it is over: go on with other work or end your turn, and do not start it again.`,
      };
    }
    case "routine_deliveries": {
      // Marked as being sent; storing the custom message the bridge posts marks each delivered (see Gooko.#stored).
      const runs = ctx.store.takeScheduleRunDeliveries(row.id);
      return {
        results: runs.map((run) => {
          const name = ctx.store.getSchedule(run.scheduleId)?.name ?? run.scheduleId;
          return {
            customType: "gooko-routine-result",
            content: `Routine result: ${name} · ${clock(run.finishedAt ?? run.startedAt)}\n\n${run.result ?? run.summary ?? ""}`,
            details: { runId: run.id, scheduleId: run.scheduleId, name, conversationId: run.conversationId, status: run.status },
          };
        }),
      };
    }
    default:
      throw new Error(`unknown method ${method}`);
  }
}
