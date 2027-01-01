import assert from "node:assert/strict";
import { test } from "node:test";
import { compactingShows } from "../apps/desktop/src/views/conversation/compactingShows.ts";
import type { LiveTurn, NowIs } from "../src/shared/live-turn.ts";

test("a compaction after a turn does not move the page of a person nobody keeps waiting, one they asked for says so", () => {
  const turn = (now: NowIs): { turn: LiveTurn } => ({ turn: { clock: { ms: 0 }, now: { ...now, since: 0 }, steps: {} } });
  const itself = turn({ is: "organizing", reason: "threshold" });
  const asked = turn({ is: "organizing", reason: "manual" });
  assert.equal(compactingShows(itself, false, false), false);
  assert.equal(compactingShows(itself, false, true), true);
  assert.equal(compactingShows(asked, false, false), true);
  assert.equal(compactingShows(asked, true, false), false);
  assert.equal(compactingShows(turn({ is: "thinking" }), false, true), false);
  assert.equal(compactingShows({}, false, true), false);
});
