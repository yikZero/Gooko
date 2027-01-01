// Whether a pull request can be merged now, and what it waits for when not: from what GitHub said of it last. Merging
// goes through `gh pr merge` without `--admin`, which refuses what the repository's rules hold back.

import type { PrInfo } from "../protocol.ts";

/** What stands between it and its merge, the most pressing first; `merged` and `closed`: there is nothing left to merge. */
export type MergeHold =
  "merged" | "closed" | "draft" | "conflict" | "checks_failed" | "changes_requested" | "permission" | "review" | "checks_pending" | "behind" | "rules";

export interface MergeStanding {
  /** None: it is ready. */
  readonly hold?: MergeHold;
  /** Merging all the same would be refused, and by what: `permission` of this account, or the repository's `rules`. */
  readonly refusedBy?: "permission" | "rules";
}

/** What `gh pr merge` refuses by GitHub's own verdict (`mergeStateStatus`). */
const REFUSED: ReadonlySet<string | undefined> = new Set(["BLOCKED", "BEHIND", "DIRTY", "DRAFT"]);

export function mergeStanding(pr: PrInfo): MergeStanding {
  if (pr.state === "MERGED") return { hold: "merged", refusedBy: "rules" };
  if (pr.state !== "OPEN") return { hold: "closed", refusedBy: "rules" };
  const hold = holdOf(pr);
  if (!hold) return {};
  if (pr.viewerCanMerge === false) return { hold, refusedBy: "permission" };
  return hold === "draft" || hold === "conflict" || hold === "review" || REFUSED.has(pr.mergeStateStatus) ? { hold, refusedBy: "rules" } : { hold };
}

function holdOf(pr: PrInfo): MergeHold | undefined {
  if (pr.draft) return "draft";
  if (pr.mergeable === "CONFLICTING" || pr.mergeStateStatus === "DIRTY") return "conflict";
  if ((pr.checks?.failed ?? 0) > 0) return "checks_failed";
  if (pr.reviewDecision === "CHANGES_REQUESTED") return "changes_requested";
  if (pr.viewerCanMerge === false) return "permission";
  if (pr.reviewDecision === "REVIEW_REQUIRED") return "review";
  // Before the checks: they run again once it is updated.
  if (pr.mergeStateStatus === "BEHIND") return "behind";
  if ((pr.checks?.pending ?? 0) > 0) return "checks_pending";
  return pr.mergeStateStatus === "BLOCKED" ? "rules" : undefined;
}
