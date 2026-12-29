// A turn's "learning & maintenance receipts" (profile, memory, project, action, skill and scheduled-task writes) as the
// desktop shows them. What each call changed comes from the server with the call's result (`tool_result.receipt`,
// src/shared/receipts.ts); here a project's id becomes its name, each receipt gets the settings page it opens, and its words.
import type { ReceiptChange, ReceiptField, ReceiptKind, ReceiptPreview, ToolReceipt } from "../../../src/shared/receipts.ts";
import type { useT } from "./i18n.ts";
import type { SettingsSection } from "./navigation.ts";

export interface MaintenanceReceipt {
  readonly key: string;
  readonly kind: ReceiptKind;
  readonly target: string;
  readonly detail?: string;
  readonly section?: SettingsSection;
  readonly preview?: ReceiptPreview;
  readonly changes?: readonly ReceiptChange[];
}

function sectionOf(receipt: ToolReceipt): SettingsSection | undefined {
  switch (receipt.kind) {
    case "profile":
      return "personalization";
    case "memory":
      return undefined;
    case "project":
    case "action":
    case "action-delete":
      return receipt.project ? `project:${receipt.project}` : undefined;
    case "skill":
    case "skill-delete":
      return "skills";
    case "schedule":
    case "schedule-delete":
      return "routines";
  }
}

/** Whether a turn's strip shows a receipt: not the memory notes the assistant keeps as it goes (a line under nearly every
 * turn is noise), nor what it deleted (nothing is left to open, and its steps say so). iOS leaves them out too
 * (`ToolReceipt.isShownInTurn`). */
export function isShownInTurn(receipt: ToolReceipt): boolean {
  return receipt.kind !== "memory" && !receipt.kind.endsWith("-delete");
}

/** A turn's receipts (one for each thing, `latestReceipts`) as shown: a changed project by its name, an action with its project's name. */
export function shownReceipts(receipts: readonly ToolReceipt[], projectTitle: (id: string) => string): MaintenanceReceipt[] {
  return receipts.map((receipt) => {
    const section = sectionOf(receipt);
    const ofProject = receipt.kind !== "project" && receipt.project ? projectTitle(receipt.project) : undefined;
    const detail = ofProject ?? receipt.detail;
    return {
      key: receipt.key,
      kind: receipt.kind,
      target: receipt.kind === "project" ? projectTitle(receipt.project ?? receipt.target) : receipt.target,
      ...(detail ? { detail } : {}),
      ...(section ? { section } : {}),
      ...(receipt.preview ? { preview: receipt.preview } : {}),
      ...(receipt.changes ? { changes: receipt.changes } : {}),
    };
  });
}

/** Whether the turn made it: what a scheduled task or a skill always has (when it runs, its text) had nothing before. */
function isNew({ kind, changes = [] }: MaintenanceReceipt): boolean {
  if (kind === "schedule") return changes.some(({ when }) => when && !when.from);
  return kind === "skill" && changes.some(({ field, pieces }) => field === "body" && !pieces);
}

/** How a new thing does its work, which its settings page has: the card says what it is for and when it runs. */
const WORKINGS: ReadonlySet<ReceiptField> = new Set(["delivery", "model", "thinking", "timeout", "notifyLimit", "prompt", "precheck", "body"]);

/**
 * What the card over a receipt shows, if there is one: what changed, field by field, and of something new only what it
 * is; or the text or diff written, of a memory file, an older result, and of what was changed and changed back.
 */
export function receiptCard(receipt: MaintenanceReceipt): Pick<MaintenanceReceipt, "changes" | "preview"> | undefined {
  const { changes, preview } = receipt;
  if (changes?.length) {
    if (!isNew(receipt)) return { changes };
    // Without a description, its instructions are all that says what it is for.
    const described = changes.some(({ field }) => field === "description");
    return { changes: changes.filter(({ field }) => !WORKINGS.has(field) || (field === "prompt" && !described)) };
  }
  return preview?.content || preview?.changes?.length ? { preview } : undefined;
}

/** The receipt line's words: made or changed, where the result says which. */
export function receiptLabel(t: ReturnType<typeof useT>, r: MaintenanceReceipt): string {
  const made = isNew(r);
  const changed = !made && Boolean(r.changes?.length);
  switch (r.kind) {
    case "profile":
      return t("receipt.profile");
    case "memory":
      return t("receipt.memory");
    case "project":
      return t("receipt.project", { project: r.target });
    case "action":
      return t("receipt.action", { name: r.target });
    case "action-delete":
      return t("receipt.actionDelete", { name: r.target });
    case "skill":
      return t(made ? "receipt.skillNew" : changed ? "receipt.skillChanged" : "receipt.skill", { name: r.target });
    case "skill-delete":
      return t("receipt.skillDelete", { name: r.target });
    case "schedule":
      return t(made ? "receipt.scheduleNew" : changed ? "receipt.scheduleChanged" : "receipt.schedule", { name: r.target });
    case "schedule-delete":
      return t("receipt.scheduleDelete", { name: r.target });
  }
}
