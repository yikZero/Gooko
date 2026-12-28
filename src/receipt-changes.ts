// What saving something changed in it, field by field, for the person: the card over a receipt (`ToolReceipt.changes`,
// src/shared/receipts.ts). The model is not sent it (`FOR_PERSON`). It reads what was there before, so it is worked out
// where the thing is saved. Values of environment variables are never in it, only their names.
import type { ProjectDifference } from "./projects/changes.ts";
import type { ProjectDetail, ScheduleInfo } from "./protocol.ts";
import { lineChanges } from "./shared/line-diff.ts";
import { cut } from "./shared/message-format.ts";
import type { ReceiptChange, ReceiptField } from "./shared/receipts.ts";
import { DEFAULT_ROUTINE_TIMEOUT_MINUTES } from "./store-format.ts";

const MAX_TEXT_CHARS = 800;
const MAX_VALUE_CHARS = 200;
const MAX_PIECES = 6;

type Value = string | number | boolean | undefined;

const changeList = (folder?: string) => {
  const changes: ReceiptChange[] = [];
  const about = folder ? { folder } : {};
  return {
    changes,
    value(field: ReceiptField, before: Value, after: Value) {
      const [from = "", to = ""] = [before, after].map((value) => String(value ?? ""));
      if (from === to) return;
      changes.push({ field, ...about, ...(from ? { from: cut(from, MAX_VALUE_CHARS) } : {}), ...(to ? { to: cut(to, MAX_VALUE_CHARS) } : {}) });
    },
    /** A longer text: how it begins now, and the pieces that changed when there was one before. */
    text(field: ReceiptField, before = "", after = "") {
      if (before.trim() === after.trim()) return;
      const now = after.trim() ? { to: cut(after.trim(), MAX_TEXT_CHARS) } : {};
      if (!before.trim()) {
        changes.push({ field, ...about, ...now });
        return;
      }
      const all = lineChanges(before, after);
      const pieces = all.slice(0, MAX_PIECES).map(({ removed, added }) => ({
        ...(removed ? { removed: cut(removed, MAX_TEXT_CHARS) } : {}),
        ...(added ? { added: cut(added, MAX_TEXT_CHARS) } : {}),
      }));
      const more = all.length - pieces.length;
      if (pieces.length) changes.push({ field, ...about, ...now, pieces, ...(more ? { more } : {}) });
    },
  };
};

const whenOf = ({ kind, cronExpr, runAt, untilAt }: ScheduleInfo) => ({
  kind,
  ...(kind === "cron" && cronExpr ? { cronExpr } : {}),
  ...(kind === "once" && runAt ? { runAt } : {}),
  ...(kind === "watch" && untilAt ? { untilAt } : {}),
});

/** Not said: whose it is and what the server keeps of it, and what only its person sets. `when` says the times. */
type Unsaid =
  | "id"
  | "userId"
  | "cronExpr"
  | "untilAt"
  | "secrets"
  | "missingSecrets"
  | "editedIn"
  | "builtin"
  | "nextRunAt"
  | "ended"
  | "upcoming"
  | "lastRunAt"
  | "lastStatus"
  | "lastAmiss"
  | "lastSummary"
  | "createdAt"
  | "updatedAt";

/**
 * `before` undefined: a new one, of which only what is not as usual is said. `task`: the one a follow-up is about, kept
 * apart from it. A field a schedule gets is said here or named in `Unsaid`: the compiler asks.
 */
export function scheduleChanges(
  before: ScheduleInfo | undefined,
  after: ScheduleInfo,
  task: { readonly before?: string | undefined; readonly after?: string | undefined } = {},
): ReceiptChange[] {
  const { changes, value, text } = changeList();
  const say: Record<Exclude<keyof ScheduleInfo, Unsaid> | "task", () => void> = {
    name: () => before && value("name", before.name, after.name),
    enabled: () => value("enabled", before?.enabled ?? true, after.enabled),
    kind: () => {
      const from = before && whenOf(before);
      const to = whenOf(after);
      if (JSON.stringify(from) !== JSON.stringify(to)) changes.push({ field: "when", when: { ...(from ? { from } : {}), to } });
    },
    runAt: () => after.kind === "watch" && value("firstCheck", before?.kind === "watch" ? before.runAt : undefined, after.runAt),
    timezone: () => before && value("timezone", before.timezone, after.timezone),
    description: () => text("description", before?.description, after.description),
    project: () => value("project", before?.project, after.project),
    assistant: () => value("assistant", before?.assistant, after.assistant),
    task: () => value("task", task.before, task.after),
    delivery: () => value("delivery", before?.delivery ?? "findings", after.delivery),
    model: () => value("model", before?.model, after.model),
    thinking: () => value("thinking", before?.thinking, after.thinking),
    timeoutMinutes: () => value("timeout", before?.timeoutMinutes ?? DEFAULT_ROUTINE_TIMEOUT_MINUTES, after.timeoutMinutes),
    notifyLimit: () => value("notifyLimit", before?.notifyLimit, after.notifyLimit),
    timeSensitive: () => value("timeSensitive", before?.timeSensitive ?? false, after.timeSensitive ?? false),
    prompt: () => text("prompt", before?.prompt, after.prompt),
    precheckScript: () => text("precheck", before?.precheckScript, after.precheckScript),
  };
  for (const one of Object.values(say)) one();
  // A new one was nothing else before: the usual it differs from is not said.
  return before ? changes : changes.map(({ from: _usual, ...change }) => change);
}

interface SkillText {
  readonly description: string;
  readonly body: string;
  /** Only its person starts it. */
  readonly manualOnly: boolean;
}

export function skillChanges(before: SkillText | undefined, after: SkillText): ReceiptChange[] {
  const { changes, value, text } = changeList();
  text("description", before?.description, after.description);
  if (before || after.manualOnly) value("manualOnly", before?.manualOnly, after.manualOnly);
  text("body", before?.body, after.body);
  return changes;
}

export function profileChanges(before: string, after: string, language?: { readonly before?: string; readonly after?: string }): ReceiptChange[] {
  const { changes, value, text } = changeList();
  if (language) value("replyLanguage", language.before, language.after);
  text("profile", before, after);
  return changes;
}

/** Of a project's differences, what the card says; the folder only in a project of several. */
export function projectChanges(differences: readonly ProjectDifference[], after: Pick<ProjectDetail, "folders">): ReceiptChange[] {
  return differences.flatMap((difference) => {
    const { changes, value, text } = changeList(after.folders.length > 1 ? difference.folder : undefined);
    if (difference.kind === "value") value(difference.field, difference.before, difference.after);
    else if (difference.kind === "script" || difference.kind === "text") text(difference.field, difference.before, difference.after);
    else text(difference.field, difference.before.join("\n"), difference.after.join("\n"));
    if (difference.kind === "env") value("envValues", undefined, difference.updated.join(", "));
    return changes;
  });
}
