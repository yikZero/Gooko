// What the merge dialog says of a pull request and which buttons it has, by where its merge stands
// (src/shared/pr-merge.ts). Which step answers what holds it up is the server's (`steps` of `sessions.get`).

import type { PrInfo, SessionStep, SessionStepKind } from "../../../../../src/protocol.ts";
import { type MergeHold, type MergeStanding, mergeStanding } from "../../../../../src/shared/pr-merge.ts";
import type { PlainMessageKey, Translate } from "../../i18n.ts";

export type MergeMethod = "squash" | "merge" | "rebase";

/** The step that gets a hold out of the way. */
const ANSWERS: Partial<Record<MergeHold, SessionStepKind>> = {
  conflict: "resolve_conflicts",
  checks_failed: "fix_ci",
  changes_requested: "address_reviews",
};

/** What merging all the same goes past, in the button's own words. */
const PAST: Partial<Record<MergeHold, PlainMessageKey>> = {
  checks_failed: "session.mergeDespiteCi",
  changes_requested: "session.mergeDespiteReview",
  checks_pending: "session.mergeWithoutCi",
};

/** What the rules ask for besides, where the line of the hold does not say that they do. */
const HELD_BY_RULES: ReadonlySet<MergeHold> = new Set(["checks_failed", "changes_requested", "review", "checks_pending"]);

export interface MergeChoices {
  /** Merging, and the button's words; `waits`: it can be pressed once what it waits for is there. */
  readonly merge?: { readonly label: PlainMessageKey; readonly waits?: true };
  /** The message that has the task see to what holds it up. */
  readonly step?: SessionStep;
  /** Nothing to do about it here: GitHub's page has more. */
  readonly page?: true;
  /** It is merged or closed: there is nothing left but to close this. */
  readonly over?: true;
}

export function mergeChoices(pr: PrInfo, steps: readonly SessionStep[]): MergeChoices {
  const { hold, refusedBy } = mergeStanding(pr);
  if (!hold) return { merge: { label: "session.mergeConfirm" } };
  if (hold === "merged" || hold === "closed") return { over: true };
  const merge = refusedBy ? undefined : { label: PAST[hold] ?? "session.mergeConfirm" };
  const step = steps.find((one) => one.kind === ANSWERS[hold] && one.prompt);
  if (step) return { step, ...(merge ? { merge } : {}) };
  if (merge) return { merge };
  // GitHub takes it once the checks have passed, and they go on by themselves.
  return hold === "checks_pending" && refusedBy === "rules" ? { merge: { label: "session.mergeConfirm", waits: true } } : { page: true };
}

export interface MergeStatus {
  readonly text: string;
  readonly tone?: "ok" | "warn";
  /** Why GitHub would refuse it now, where the line above does not say. */
  readonly note?: string;
}

export function mergeStatus(pr: PrInfo, t: Translate): MergeStatus {
  const standing = mergeStanding(pr);
  const note = noteKey(standing);
  return { ...statusLine(pr, standing.hold, t), ...(note ? { note: t(note) } : {}) };
}

function noteKey({ hold, refusedBy }: MergeStanding): PlainMessageKey | undefined {
  if (!hold || !refusedBy) return undefined;
  if (refusedBy === "permission") return hold === "permission" ? undefined : "session.mergeNoPermission";
  return HELD_BY_RULES.has(hold) ? "session.mergeRules" : undefined;
}

function statusLine(pr: PrInfo, hold: MergeHold | undefined, t: Translate): Omit<MergeStatus, "note"> {
  const base = pr.baseRef;
  switch (hold) {
    case "merged":
      return { text: t("session.prMerged") };
    case "closed":
      return { text: t("session.prClosed") };
    case "draft":
      return { text: t("session.mergeDraft") };
    case "conflict":
      return { text: base ? t("session.mergeConflictWith", { base }) : t("session.mergeConflict"), tone: "warn" };
    case "checks_failed":
      return { text: failedChecks(pr, t), tone: "warn" };
    case "changes_requested":
      return { text: t("session.mergeWantsChanges"), tone: "warn" };
    case "permission":
      return { text: t("session.mergeNoPermission") };
    case "review":
      return { text: t("session.mergeWaitsReview") };
    case "checks_pending":
      return { text: t("session.mergeChecksPending", { count: pr.checks?.pending ?? 0 }) };
    case "behind":
      return { text: base ? t("session.mergeBehind", { base }) : t("session.mergeRules") };
    case "rules":
      return { text: t("session.mergeRules") };
    default:
      return pr.checks ? { text: t("session.mergeChecksPassed"), tone: "ok" } : { text: t("session.mergeNoChecks") };
  }
}

/** The first by its name, as the list may have fewer than the count (the server sends thirty). */
function failedChecks(pr: PrInfo, t: Translate): string {
  const failed = pr.checks?.failed ?? 0;
  const name = pr.checks?.items.find((check) => check.status === "fail")?.name;
  if (!name) return t("session.checksFailed", { count: failed });
  return failed > 1 ? t("session.mergeCheckFailedMore", { name, count: failed - 1 }) : t("session.mergeCheckFailed", { name });
}

const METHOD = {
  squash: { name: "Squash", does: "session.mergeSquash", hint: "session.mergeSquashHint" },
  merge: { name: "Merge commit", does: "session.mergeCommit", hint: "session.mergeCommitHint" },
  rebase: { name: "Rebase", does: "session.mergeRebase", hint: "session.mergeRebaseHint" },
} as const satisfies Record<MergeMethod, { name: string; does: PlainMessageKey; hint: PlainMessageKey }>;

export const MERGE_METHODS = ["squash", "merge", "rebase"] as const satisfies readonly MergeMethod[];

/** A way to merge under Git's own name, and what it does to the commits. */
export const methodWords = (method: MergeMethod, t: Translate) => ({
  name: METHOD[method].name,
  does: t(METHOD[method].does),
  hint: t(METHOD[method].hint),
});
