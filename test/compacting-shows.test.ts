import assert from "node:assert/strict";
import { test } from "node:test";
import { compactingShows } from "../apps/desktop/src/views/conversation/compactingShows.ts";

test("a compaction after a turn does not move the page of a person nobody keeps waiting, one they asked for says so", () => {
  const itself = { compacting: true, compactionReason: "threshold" } as const;
  const asked = { compacting: true, compactionReason: "manual" } as const;
  assert.equal(compactingShows(itself, false, false), false);
  assert.equal(compactingShows(itself, false, true), true);
  // An older server gives no reason.
  assert.equal(compactingShows({ compacting: true }, false, false), false);
  assert.equal(compactingShows(asked, false, false), true);
  assert.equal(compactingShows(asked, true, false), false);
  assert.equal(compactingShows({}, false, true), false);
});
