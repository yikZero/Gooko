// What the desktop's header and details say of a task's pull requests (apps/desktop/src/views/session/shownPrs.ts), of a
// server that lists them and of one from before.
import assert from "node:assert/strict";
import { test } from "node:test";
import { headerStep, prsOf, shownPrs } from "../apps/desktop/src/views/session/shownPrs.ts";
import type { PrBadge } from "../src/protocol.ts";
import type { SessionInfo, SessionPr } from "../src/shared/rpc-results.ts";

const url = (number: number) => `https://github.com/acme/app/pull/${number}`;
const open = (number: number, extra: Partial<SessionPr> = {}): SessionPr => ({
  ...{ number, url: url(number), title: `Change ${number}`, state: "OPEN", draft: false, tone: "open", followed: false },
  ...{ steps: [{ kind: "merge" }], next: "merge" },
  ...extra,
});
const merged = (number: number) => open(number, { state: "MERGED", tone: "merged", steps: [], next: undefined });
const badge = (number: number, extra: Partial<PrBadge> = {}): PrBadge => ({ number, url: url(number), state: "OPEN", draft: false, tone: "open", ...extra });
const data = (extra: Partial<SessionInfo>) => ({ steps: [], ...extra }) as unknown as SessionInfo;

test("several open: how many and their state together, also before the details are there; the header names none of them to merge", () => {
  const several = badge(3, { open: { count: 2, tone: "failed" } });
  const info = data({ prs: [open(3), open(2), merged(1)], steps: [{ kind: "merge" }], next: "merge" });
  for (const known of [undefined, info]) {
    const shown = shownPrs(several, known);
    assert.deepEqual([shown?.several, shown?.tone], [2, "failed"]);
    // The state they show together is not that of the one named.
    assert.deepEqual([shown?.all[0]?.number, shown?.all[0]?.tone], [3, "open"]);
  }
  assert.equal(headerStep(info, false), undefined);
  // New commits without a pull request are about none of them.
  assert.equal(headerStep(data({ ...info, steps: [{ kind: "open_pr" }], next: "open_pr" }), false)?.step.kind, "open_pr");
});

test("one left open: its number and its step, whatever branch the folder is on", () => {
  const info = data({ prs: [open(2), merged(3), merged(1)] });
  const shown = shownPrs(badge(2), info);
  assert.deepEqual([shown?.number, shown?.several, shown?.live?.title], [2, undefined, "Change 2"]);
  assert.deepEqual([headerStep(info, false)?.step.kind, headerStep(info, false)?.pr?.number], ["merge", 2]);
});

test("a server that lists none: the one of the branch, with the steps and the switch of the session", () => {
  const { followed: _followed, steps: _steps, next: _next, ...pr } = open(7);
  const info = data({ git: { pr }, prFollow: true, steps: [{ kind: "merge" }], next: "merge" });
  assert.deepEqual(
    prsOf(info).map((one) => [one.number, one.followed, one.steps.length]),
    [[7, true, 1]],
  );
  // Another workspace is shown than the task's own: its pull request, not the task's.
  assert.equal(shownPrs(undefined, info)?.number, 7);
  assert.equal(headerStep(info, false)?.pr?.number, 7);
  assert.equal(shownPrs(undefined, data({ git: {} })), undefined);
});
