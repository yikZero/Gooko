// What the merge dialog offers in each state a pull request can be in: never a merge that GitHub would refuse, and one
// that goes past something says what (apps/desktop/src/views/conversation/mergeWords.ts, src/shared/pr-merge.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Translate } from "../apps/desktop/src/i18n.ts";
import { mergeChoices, mergeStatus } from "../apps/desktop/src/views/conversation/mergeWords.ts";
import type { PrInfo } from "../src/protocol.ts";
import { nextSteps } from "../src/sessions/next-steps.ts";

const key = ((name: string) => name) as Translate;
const checks = (failed: number, pending = 0): PrInfo["checks"] => ({ total: 3, passed: 3 - failed - pending, failed, pending, items: [] });
const pr = (extra: Partial<PrInfo> = {}): PrInfo => ({
  ...{
    number: 7,
    url: "https://github.com/acme/app/pull/7",
    state: "OPEN",
    draft: false,
    mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN",
    viewerCanMerge: true,
  },
  ...{ baseRef: "main", checks: checks(0) },
  ...extra,
});
/** What can be pressed, the recommended one last, and the two lines over it. */
const shown = (extra: Partial<PrInfo> = {}) => {
  const one = pr(extra);
  const { merge, step, page, over } = mergeChoices(one, nextSteps({ worktree: true, pr: one, merged: false, done: false }, "en").steps);
  const { text, note } = mergeStatus(one, key);
  const buttons = [merge && `${merge.label.replace("session.", "")}${merge.waits ? " (waits)" : ""}`, step?.kind, page && "page", over && "close"];
  return [
    buttons.filter(Boolean).join(", "),
    [text, note]
      .map((line) => line?.replace("session.", ""))
      .filter(Boolean)
      .join(", "),
  ];
};
const BLOCKED = { mergeStateStatus: "BLOCKED" };
const READ_ONLY = { viewerCanMerge: false };

test("each state has its own way on, and only what GitHub would take can be merged", () => {
  assert.deepEqual(shown(), ["mergeConfirm", "mergeChecksPassed"]);
  assert.deepEqual(shown({ checks: undefined }), ["mergeConfirm", "mergeNoChecks"]);
  // Not known yet, as GitHub says for a moment after a push: the merge itself finds out.
  assert.deepEqual(shown({ mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN", viewerCanMerge: undefined }), ["mergeConfirm", "mergeChecksPassed"]);

  assert.deepEqual(shown({ checks: checks(1), mergeStateStatus: "UNSTABLE" }), ["mergeDespiteCi, fix_ci", "checksFailed"]);
  assert.deepEqual(shown({ checks: checks(1), ...BLOCKED }), ["fix_ci", "checksFailed, mergeRules"]);
  assert.deepEqual(shown({ checks: checks(0, 1), mergeStateStatus: "UNSTABLE" }), ["mergeWithoutCi", "mergeChecksPending"]);
  assert.deepEqual(shown({ checks: checks(0, 1), ...BLOCKED }), ["mergeConfirm (waits)", "mergeChecksPending, mergeRules"]);

  assert.deepEqual(shown({ mergeable: "CONFLICTING", mergeStateStatus: "DIRTY", checks: checks(1) }), ["resolve_conflicts", "mergeConflictWith"]);
  assert.deepEqual(shown({ reviewDecision: "CHANGES_REQUESTED", ...BLOCKED }), ["address_reviews", "mergeWantsChanges, mergeRules"]);
  assert.deepEqual(shown({ reviewDecision: "REVIEW_REQUIRED", checks: checks(0, 1), ...BLOCKED }), ["page", "mergeWaitsReview, mergeRules"]);
  assert.deepEqual(shown({ mergeStateStatus: "BEHIND", checks: checks(0, 1) }), ["page", "mergeBehind"]);
  assert.deepEqual(shown(BLOCKED), ["page", "mergeRules"]);
  assert.deepEqual(shown({ draft: true, mergeStateStatus: "DRAFT" }), ["page", "mergeDraft"]);
  assert.deepEqual(shown({ state: "MERGED" }), ["close", "prMerged"]);
  assert.deepEqual(shown({ state: "CLOSED", checks: checks(1) }), ["close", "prClosed"]);
});

test("without the right to merge, its work can still be done and nothing offers the merge", () => {
  assert.deepEqual(shown(READ_ONLY), ["page", "mergeNoPermission"]);
  assert.deepEqual(shown({ ...READ_ONLY, checks: checks(0, 1) }), ["page", "mergeNoPermission"]);
  assert.deepEqual(shown({ ...READ_ONLY, checks: checks(1), mergeStateStatus: "UNSTABLE" }), ["fix_ci", "checksFailed, mergeNoPermission"]);
  assert.deepEqual(shown({ ...READ_ONLY, mergeable: "CONFLICTING" }), ["resolve_conflicts", "mergeConflictWith, mergeNoPermission"]);
});
