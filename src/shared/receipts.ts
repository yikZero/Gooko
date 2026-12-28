// What a maintenance tool call changed (the profile, a memory file, a project, an action, a skill, a scheduled task),
// read once from the call's whole arguments and its result. The server hangs it on the call's result
// (`tool_result.receipt`), joined with what the same turn changed of the same thing before (`joinReceipts`); a client
// words the last one of each thing.

import type { ScheduleInfo } from "../protocol.ts";
import { safeSlice } from "./message-format.ts";

export type ReceiptKind = "profile" | "memory" | "project" | "action" | "action-delete" | "skill" | "skill-delete" | "schedule" | "schedule-delete";

export interface ReceiptDiffChunk {
  readonly removed?: string;
  readonly added?: string;
}

export interface ReceiptPreview {
  readonly mode: "write" | "edit";
  readonly content?: string;
  readonly changes?: readonly ReceiptDiffChunk[];
  /** How many changes there were beyond those in `changes`. */
  readonly more?: number;
}

/** What of a thing changed; a client words it. */
export type ReceiptField =
  | "name"
  | "enabled"
  | "when"
  | "firstCheck"
  | "timezone"
  | "description"
  | "project"
  | "assistant"
  | "task"
  | "delivery"
  | "model"
  | "thinking"
  | "timeout"
  | "notifyLimit"
  | "timeSensitive"
  | "prompt"
  | "precheck"
  | "body"
  | "manualOnly"
  | "profile"
  | "replyLanguage"
  | "title"
  | "folders"
  | "worktree"
  | "base"
  | "branchPrefix"
  | "warmPool"
  | "copyFiles"
  | "setupScript"
  | "archiveScript"
  | "startScript"
  | "env"
  | "envValues"
  | "instructions";

/** When a scheduled task runs. */
export type ReceiptWhen = Pick<ScheduleInfo, "kind" | "cronExpr" | "runAt" | "untilAt">;

export interface ReceiptChange {
  readonly field: ReceiptField;
  /** The source folder it is about, in a project of several: its name, or its path when another has the same name. */
  readonly folder?: string;
  /** The value before (none: it was not set) and now (none: it was taken away); of a longer text only how it begins now. */
  readonly from?: string;
  readonly to?: string;
  /** The same for `when`. */
  readonly when?: { readonly from?: ReceiptWhen; readonly to: ReceiptWhen };
  /** For a longer text that was there before: the pieces that changed, to show in place of `to`. */
  readonly pieces?: readonly ReceiptDiffChunk[];
  /** How many pieces there were beyond those in `pieces`. */
  readonly more?: number;
}

/** Where the server's answer to a tool keeps what only the person sees: it is stored with the result, not sent to the model. */
export const FOR_PERSON = "for_person";

export interface ToolReceipt {
  /** The same for two calls that changed the same thing: a turn shows them as one. */
  readonly key: string;
  readonly kind: ReceiptKind;
  /** What was changed: `USER.md`, a memory file's path, a project's id, an action as `/name`, a skill's or a task's name. */
  readonly target: string;
  /** The id of the project changed, or of the one an action belongs to. A client shows its name. */
  readonly project?: string;
  readonly detail?: string;
  readonly preview?: ReceiptPreview;
  /** What changed, field by field (src/receipt-changes.ts). Results from before 0.11.0 have none. */
  readonly changes?: readonly ReceiptChange[];
}

const MAX_PREVIEW_CHARS = 1600;
const MAX_CHUNK_CHARS = 800;
const MAX_CHUNKS = 8;
/** A name (a path, an id, a skill's or a task's name) and a detail are a line each, however long the call's arguments made them. */
const MAX_NAME_CHARS = 200;
const MAX_DETAIL_CHARS = 400;

function parseObject(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

function parseJsonResult(text: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

function extractMemoryPath(rawPath: unknown): string | undefined {
  if (typeof rawPath !== "string" || !rawPath.trim()) return undefined;
  const normalized = rawPath.replace(/\\/g, "/");
  const match = /(?:^|\/)(memory\/[^/]+(?:\/[^/]+)*\.md)$/.exec(normalized);
  return match?.[1];
}

function clipText(raw: string, maxLen: number): string {
  const trimmed = raw.trim();
  if (trimmed.length <= maxLen) return trimmed;
  // Never half of an emoji: a receipt goes on the wire, and a lone half is not valid JSON text for the apps.
  return `${safeSlice(trimmed, 0, maxLen - 1).trimEnd()}…`;
}

/** Strips identical leading/trailing anchor lines so edit previews focus on what actually changed. */
function diffEditPair(oldRaw: string | undefined, newRaw: string | undefined): ReceiptDiffChunk | undefined {
  const oldLines = (oldRaw ?? "").replace(/\r\n/g, "\n").split("\n");
  const newLines = (newRaw ?? "").replace(/\r\n/g, "\n").split("\n");
  let start = 0;
  while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) {
    start += 1;
  }
  let oldEnd = oldLines.length - 1;
  let newEnd = newLines.length - 1;
  while (oldEnd >= start && newEnd >= start && oldLines[oldEnd] === newLines[newEnd]) {
    oldEnd -= 1;
    newEnd -= 1;
  }
  const removed = oldRaw ? clipText(oldLines.slice(start, oldEnd + 1).join("\n"), MAX_CHUNK_CHARS) : "";
  const added = newRaw ? clipText(newLines.slice(start, newEnd + 1).join("\n"), MAX_CHUNK_CHARS) : "";
  if (!removed && !added) return undefined;
  return {
    ...(removed ? { removed } : {}),
    ...(added ? { added } : {}),
  };
}

/** As many of the changes as a card shows, and how many it leaves out (`more` were left out already). */
function firstChunks(chunks: readonly ReceiptDiffChunk[], more = 0): { readonly shown: readonly ReceiptDiffChunk[]; readonly more?: number } {
  const left = more + Math.max(0, chunks.length - MAX_CHUNKS);
  return { shown: chunks.slice(0, MAX_CHUNKS), ...(left ? { more: left } : {}) };
}

function extractEditPreview(args: Record<string, unknown>): ReceiptPreview | undefined {
  const chunks: ReceiptDiffChunk[] = [];
  if (Array.isArray(args.edits)) {
    for (const rawEdit of args.edits) {
      const edit = parseObject(rawEdit);
      const oldText = typeof edit.oldText === "string" ? edit.oldText : undefined;
      const newText = typeof edit.newText === "string" ? edit.newText : undefined;
      const chunk = diffEditPair(oldText, newText);
      if (chunk) chunks.push(chunk);
    }
  } else {
    const oldText = typeof args.oldText === "string" ? args.oldText : undefined;
    const newText = typeof args.newText === "string" ? args.newText : undefined;
    const chunk = diffEditPair(oldText, newText);
    if (chunk) chunks.push(chunk);
  }
  if (chunks.length === 0) return undefined;
  const { shown, ...more } = firstChunks(chunks);
  return { mode: "edit", changes: shown, ...more };
}

function extractWritePreview(args: Record<string, unknown>): ReceiptPreview | undefined {
  const raw = typeof args.content === "string" ? args.content.trim() : "";
  if (!raw) return undefined;
  return { mode: "write", content: clipText(raw, MAX_PREVIEW_CHARS) };
}

const RECEIPT_TOOLS = new Set([
  "save_user_context",
  "save_project",
  "save_action",
  "delete_action",
  "save_skill",
  "delete_skill",
  "save_schedule",
  "delete_schedule",
  "write",
  "edit",
]);

/** Whether a call to this tool can leave a receipt (so its arguments are worth looking up). */
export const leavesReceipt = (toolName: string): boolean => RECEIPT_TOOLS.has(toolName);

/**
 * The receipt of one finished call, from its whole arguments and its result's whole text; none for a tool that keeps
 * nothing, a call that failed (the result says so, or its JSON carries an `error`) or one that changed nothing.
 */
export function receiptOf(
  toolName: string,
  rawArgs: unknown,
  result: { readonly isError?: boolean; readonly text: string; readonly details?: unknown },
): ToolReceipt | undefined {
  const whole = wholeReceiptOf(toolName, rawArgs, result);
  if (!whole) return undefined;
  const changes = parseObject(parseObject(result.details)[FOR_PERSON]).changes as ReceiptChange[] | undefined;
  // What changed says it better than the whole text, or a line about it.
  const { preview: _preview, detail: _detail, ...bare } = whole;
  const receipt: ToolReceipt = changes?.length ? { ...bare, changes } : whole;
  // Its words come from the arguments: cut, so a receipt never outgrows the entry it rides on (the preview is cut where it is made).
  const short = (text: string, max = MAX_NAME_CHARS) => (text.length > max ? clipText(text, max) : text);
  return {
    ...receipt,
    key: short(receipt.key, 3 * MAX_NAME_CHARS),
    target: short(receipt.target),
    ...(receipt.project !== undefined ? { project: short(receipt.project) } : {}),
    ...(receipt.detail !== undefined ? { detail: short(receipt.detail, MAX_DETAIL_CHARS) } : {}),
  };
}

function wholeReceiptOf(toolName: string, rawArgs: unknown, result: { readonly isError?: boolean; readonly text: string }): ToolReceipt | undefined {
  if (!RECEIPT_TOOLS.has(toolName) || result.isError) return undefined;
  const args = parseObject(rawArgs);
  const parsed = parseJsonResult(result.text);
  if (parsed && typeof parsed.error === "string") return undefined;
  const str = (value: unknown): string => (typeof value === "string" ? value : "");

  switch (toolName) {
    case "save_user_context": {
      const preview = extractWritePreview(args);
      return {
        key: "profile:USER.md",
        kind: "profile",
        target: "USER.md",
        ...(typeof parsed?.chars === "number" ? { detail: `${parsed.chars} chars` } : {}),
        ...(preview ? { preview } : {}),
      };
    }
    case "save_project": {
      // `project`: a call from before the tools' own thing was always `id`. A new one's id is only in the answer.
      const project = str(args.id) || str(args.project) || str(parsed?.id);
      if (!project) return undefined;
      if (Array.isArray(parsed?.changed) && parsed.changed.length === 0) return undefined;
      return {
        key: `project:${project}`,
        kind: "project",
        target: project,
        project,
        ...(typeof parsed?.summary === "string" ? { detail: parsed.summary } : {}),
      };
    }
    case "save_action":
    case "delete_action": {
      const project = str(args.project);
      const name = str(args.name);
      if (!project || !name) return undefined;
      const kind = toolName === "save_action" ? "action" : "action-delete";
      return { key: `${kind}:${project}:${name}`, kind, target: `/${name}`, project };
    }
    case "save_skill":
    case "delete_skill": {
      const name = str(args.name);
      if (!name) return undefined;
      const kind = toolName === "save_skill" ? "skill" : "skill-delete";
      const detail = kind === "skill" && typeof args.description === "string" ? { detail: args.description } : {};
      // An assistant's own and the shared one of a name are two skills.
      return { key: `${kind}:${args.scope === "shared" ? "shared" : "assistant"}:${name}`, kind, target: name, ...detail };
    }
    case "save_schedule": {
      const schedule = parseObject(parsed?.schedule);
      const id = str(schedule.id) || str(args.id);
      const name = str(schedule.name) || str(args.name) || id;
      return name ? { key: `schedule:${id || name}`, kind: "schedule", target: name } : undefined;
    }
    case "delete_schedule": {
      const id = str(args.id);
      return id ? { key: `schedule-delete:${id}`, kind: "schedule-delete", target: id } : undefined;
    }
    case "write":
    case "edit": {
      const path = extractMemoryPath(args.path);
      if (!path) return undefined;
      const preview = toolName === "write" ? extractWritePreview(args) : extractEditPreview(args);
      return { key: `memory:${path}`, kind: "memory", target: path, ...(preview ? { preview } : {}) };
    }
    default:
      return undefined;
  }
}

function mergePreview(prev: ReceiptPreview | undefined, next: ReceiptPreview | undefined): ReceiptPreview | undefined {
  if (!next) return prev;
  if (!prev) return next;
  if (prev.mode === "edit" && next.mode === "edit") {
    const { shown, ...more } = firstChunks([...(prev.changes ?? []), ...(next.changes ?? [])], (prev.more ?? 0) + (next.more ?? 0));
    return { mode: "edit", changes: shown, ...more };
  }
  // A whole write replaces what was shown before it; an edit after a write shows only the edit.
  return next;
}

/** Whether `next` takes back what `prev` did to a text. */
const takenBack = (prev: readonly ReceiptDiffChunk[], next: readonly ReceiptDiffChunk[]): boolean =>
  prev.length === next.length && prev.every(({ removed, added }, at) => removed === next[at]!.added && added === next[at]!.removed);

/** What two changes of one field come to, from before the first to after the second; none when it is as it was. */
function mergeChange(prev: ReceiptChange, next: ReceiptChange): ReceiptChange | undefined {
  const { field, folder, to } = next;
  const about = { field, ...(folder !== undefined ? { folder } : {}) };
  const now = to !== undefined ? { to } : {};
  if (next.when) {
    const from = prev.when?.from;
    if (from && JSON.stringify(from) === JSON.stringify(next.when.to)) return undefined;
    return { ...about, when: { ...(from ? { from } : {}), to: next.when.to } };
  }
  // Names, not a value: both calls' count.
  if (field === "envValues") return { ...about, to: [...new Set([prev.to, to].flatMap((names) => names?.split(", ") ?? []))].join(", ") };
  if (prev.pieces) {
    const pieces = next.pieces ?? (to !== undefined ? [{ added: to }] : []);
    const left = (prev.more ?? 0) + (next.more ?? 0);
    if (!left && takenBack(prev.pieces, pieces)) return undefined;
    const { shown, ...more } = firstChunks([...prev.pieces, ...pieces], left);
    return { ...about, ...now, pieces: shown, ...more };
  }
  // There was nothing before the first call (a text without pieces, a value without `from`), or `from`.
  return prev.from === to ? undefined : { ...about, ...(prev.from !== undefined ? { from: prev.from } : {}), ...now };
}

/** From what each field was before the first call to what it is after the last. */
function mergeChanges(prev: readonly ReceiptChange[] | undefined, next: readonly ReceiptChange[] | undefined): readonly ReceiptChange[] | undefined {
  if (!prev || !next) return next ?? prev;
  const keyOf = ({ field, folder = "" }: ReceiptChange) => `${field}:${folder}`;
  const fields = new Map(prev.map((change) => [keyOf(change), change]));
  for (const change of next) {
    const was = fields.get(keyOf(change));
    const merged = was ? mergeChange(was, change) : change;
    if (merged) fields.set(keyOf(change), merged);
    else fields.delete(keyOf(change));
  }
  return [...fields.values()];
}

/**
 * What two calls of one turn that changed the same thing (`key`) come to: the last detail given; two edits show their
 * changes together (eight at most), and a later whole write, or an edit after a write, replaces the preview.
 */
export function joinReceipts(prev: ToolReceipt | undefined, next: ToolReceipt): ToolReceipt {
  if (!prev) return next;
  const preview = mergePreview(prev.preview, next.preview);
  const changes = mergeChanges(prev.changes, next.changes);
  return { ...prev, ...(next.detail ? { detail: next.detail } : {}), ...(preview ? { preview } : {}), ...(changes ? { changes } : {}) };
}

/** Of a deletion's receipt: the key of what was saved and is gone with it. */
export const deletedKey = ({ kind, key }: ToolReceipt): string | undefined => (kind.endsWith("-delete") ? key.replace("-delete:", ":") : undefined);

/**
 * The receipts a turn shows, of its results' in order: one for each thing changed, at the place of its first call. The
 * last one given stands for them all: the server joined those before it (`joinReceipts`). Of something saved and then
 * deleted only the deletion is left.
 */
export function latestReceipts(receipts: readonly ToolReceipt[]): ToolReceipt[] {
  // A key set again keeps its place in a Map.
  const latest = new Map<string, ToolReceipt>();
  for (const receipt of receipts) {
    const gone = deletedKey(receipt);
    if (gone) latest.delete(gone);
    latest.set(receipt.key, receipt);
  }
  return [...latest.values()];
}
