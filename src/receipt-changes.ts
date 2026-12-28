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
      const pieces = lineChanges(before, after)
        .slice(0, MAX_PIECES)
        .map(({ removed, added }) => ({
          ...(removed ? { removed: cut(removed, MAX_TEXT_CHARS) } : {}),
          ...(added ? { added: cut(added, MAX_TEXT_CHARS) } : {}),
        }));
      if (pieces.length) changes.push({ field, ...about, ...now, pieces });
    },
  };
};

const whenOf = ({ kind, cronExpr, runAt, untilAt }: ScheduleInfo) => ({
  kind,
  ...(kind === "cron" && cronExpr ? { cronExpr } : {}),
  ...(kind === "once" && runAt ? { runAt } : {}),
  ...(kind === "watch" && untilAt ? { untilAt } : {}),
});

/** `before` undefined: a new one, of which only what is not as usual is said. */
export function scheduleChanges(before: ScheduleInfo | undefined, after: ScheduleInfo): ReceiptChange[] {
  const { changes, value, text } = changeList();
  if (before) value("name", before.name, after.name);
  value("enabled", before?.enabled ?? true, after.enabled);
  const from = before && whenOf(before);
  const to = whenOf(after);
  if (JSON.stringify(from) !== JSON.stringify(to)) changes.push({ field: "when", when: { ...(from ? { from } : {}), to } });
  if (after.kind === "watch") value("firstCheck", before?.kind === "watch" ? before.runAt : undefined, after.runAt);
  if (before) value("timezone", before.timezone, after.timezone);
  text("description", before?.description, after.description);
  value("project", before?.project, after.project);
  value("delivery", before?.delivery ?? "findings", after.delivery);
  value("model", before?.model, after.model);
  value("thinking", before?.thinking, after.thinking);
  value("timeout", before?.timeoutMinutes ?? DEFAULT_ROUTINE_TIMEOUT_MINUTES, after.timeoutMinutes);
  value("notifyLimit", before?.notifyLimit, after.notifyLimit);
  value("timeSensitive", before?.timeSensitive ?? false, after.timeSensitive ?? false);
  text("prompt", before?.prompt, after.prompt);
  text("precheck", before?.precheckScript, after.precheckScript);
  // A new one was nothing else before: the usual it differs from is not said.
  return before ? changes : changes.map(({ from: _usual, ...change }) => change);
}

interface SkillText {
  readonly description: string;
  readonly body: string;
}

export function skillChanges(before: SkillText | undefined, after: SkillText): ReceiptChange[] {
  const { changes, text } = changeList();
  text("description", before?.description, after.description);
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
