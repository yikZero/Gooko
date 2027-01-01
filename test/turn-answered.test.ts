// With its answer given a run may go on for seconds, asking a model whose turn it is. The head said that the turn had
// taken 12 seconds while the composer still offered Stop, and the task could not be checked off.
import assert from "node:assert/strict";
import { test } from "node:test";
import { isAtWork, stoppableIn } from "../apps/desktop/src/clientTypes.ts";
import { type AgentLive, type LiveTurn, liveTurn, type ServerFacts } from "../src/shared/live-turn.ts";

const facts: ServerFacts = {
  now: 1,
  before: undefined,
  id: "u1",
  after: undefined,
  since: 0,
  tookMs: 12_000,
  queued: false,
  organizing: undefined,
  ends: false,
  stopping: false,
  answered: true,
  waitsOn: () => false,
  unfinished: [],
  asks: () => false,
  unshown: () => false,
};
const closing: AgentLive = { at: "closing" };
const shown = (turn: LiveTurn) => ({ atWork: isAtWork({ turn }), stops: stoppableIn({ turn }) });

test("a turn whose answer is stored is over for its person, though its run is not", () => {
  assert.deepEqual(shown(liveTurn(closing, facts)), { atWork: false, stops: "" });
  assert.deepEqual(shown(liveTurn(closing, { ...facts, ends: true })), { atWork: false, stops: "" });
});

test("one that closes without an answer, or goes on after it, is still at work", () => {
  assert.deepEqual(shown(liveTurn(closing, { ...facts, answered: false })), { atWork: true, stops: "u1" });
  assert.deepEqual(shown(liveTurn({ at: "answering" }, facts)), { atWork: true, stops: "u1" });
});
