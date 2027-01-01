// Between its last words and the end of a run an agent takes a moment to decide what follows. It was read as thinking,
// which showed for some milliseconds under an answer that was whole.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type AgentLive, type LiveTurn, liveTurn, type ServerFacts } from "../src/shared/live-turn.ts";

const at = (now: number, before: LiveTurn | undefined): ServerFacts => ({
  now,
  before,
  id: "u1",
  after: undefined,
  since: 0,
  tookMs: undefined,
  queued: false,
  organizing: undefined,
  ends: false,
  stopping: false,
  answered: false,
  waitsOn: () => false,
  unfinished: [],
  asks: () => false,
  unshown: () => false,
});

/** What the turn does as its agent says one thing after the other. */
function told(...said: readonly AgentLive[]): readonly string[] {
  let turn: LiveTurn | undefined;
  return said.map((agent, i) => {
    turn = liveTurn(agent, at(i, turn));
    return turn.now.is;
  });
}

const answer = { at: 1, blocks: [{ type: "text" as const, text: "All is well." }] };

test("a turn stays at what it was while its agent decides what follows, and then is at that", () => {
  assert.deepEqual(told({ at: "answering", answer }, { at: "between" }, { at: "closing" }), ["saying", "saying", "closing"]);
  assert.deepEqual(told({ at: "answering", answer }, { at: "between" }, { at: "answering" }), ["saying", "saying", "thinking"]);
  const retry = { attempt: 3, of: 3, until: 9, error: "overloaded" };
  assert.deepEqual(told({ at: "answering", retry }, { at: "between" }, { at: "closing" }), ["retrying", "retrying", "closing"]);
  const organizing = liveTurn({ at: "between" }, { ...at(0, undefined), organizing: "threshold" });
  assert.equal(organizing.now.is, "organizing");
  assert.equal(liveTurn({ at: "between" }, at(1, organizing)).now.is, "organizing", "organized after its answer, with nothing to follow");
  assert.equal(liveTurn({ at: "answering" }, at(1, organizing)).now.is, "thinking");
  assert.deepEqual(told({ at: "between" }), ["thinking"], "nothing is known of before");
});
