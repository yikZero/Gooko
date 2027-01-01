// What is filled in on a question's card and how far its answer got (apps/desktop/src/decisionDraft.ts): a failed send
// loses none of it, and the same answers again never arrive twice.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { CommandResult } from "../apps/desktop/src/clientTypes.ts";
import { type DecisionDraft, DecisionDrafts, type SendAnswers, type Sent } from "../apps/desktop/src/decisionDraft.ts";
import type { AskQuestion, PendingDecisionBatch } from "../apps/desktop/src/decisions.ts";

const question = (id: string, more: Partial<AskQuestion> = {}): AskQuestion => ({
  id,
  callId: "c1",
  index: 0,
  question: `${id}?`,
  kind: "decision",
  multiSelect: false,
  options: [
    { id: "a", title: "A" },
    { id: "b", title: "B" },
  ],
  ...more,
});
const several: PendingDecisionBatch = {
  callId: "c1",
  questions: [question("q1"), question("q2", { multiSelect: true }), question("q3", { kind: "approval" })],
};
const single: PendingDecisionBatch = { callId: "c1", questions: [question("q1")] };

const gone = (error: string, more: object = {}): Sent => ({ failure: error, result: { status: "failed", error, ...more } as CommandResult });
const unknown: Sent = { failure: "no confirmation", result: { status: "unknown", error: "" } };

/** A store with keys k1, k2 …, and a send that ends as `outcomes` say, one after the other. */
function setup(...outcomes: Sent[]) {
  let keys = 0;
  const drafts = new DecisionDrafts(() => `k${++keys}`);
  const sends: { answers: DecisionDraft["answers"]; key: string; repeated: boolean }[] = [];
  const send: SendAnswers = async (answers, key) => {
    sends.push({ answers, key, repeated: sends.some((sent) => sent.key === key) });
    return outcomes.shift() ?? {};
  };
  return { drafts, sends, send };
}

test("answers that did not go are all still on the card, at the question it was left at, with the reason", async () => {
  const { drafts, sends, send } = setup(gone("Not connected", { unsent: true }));
  await drafts.answer(several, "q1", { option: "b" }, send);
  assert.equal(drafts.get("c1").index, 1);
  await drafts.answer(several, "q2", { options: ["b"], text: "and more" }, send);
  assert.equal(sends.length, 0, "the last one sends them");
  await drafts.answer(several, "q3", "approve", send);
  const answers = { q1: { option: "b" }, q2: { options: ["b"], text: "and more" }, q3: "approve" };
  const { index, failure, state, answers: kept, filled } = drafts.get("c1");
  assert.deepEqual({ index, failure, state, kept }, { index: 2, failure: "Not connected", state: undefined, kept: answers });
  assert.deepEqual(filled.q2, { own: "and more", picked: ["b"] });

  await drafts.send(several, send);
  assert.deepEqual(
    sends.map((sent) => sent.answers),
    [answers, answers],
  );
  assert.deepEqual([drafts.get("c1").state, drafts.get("c1").failure], ["sent", undefined]);
});

test("the same answers go under the key they may have arrived under; other answers, and refused ones, under a new one", async () => {
  const keysOf = async (outcomes: Sent[], then: (drafts: DecisionDrafts, send: SendAnswers) => Promise<void>) => {
    const { drafts, sends, send } = setup(...outcomes);
    await drafts.answer(single, "q1", { text: "both" }, send);
    await then(drafts, send);
    return sends.map(({ key, repeated }) => `${key}${repeated ? " again" : ""}`);
  };
  const again = (drafts: DecisionDrafts, send: SendAnswers) => drafts.send(single, send);
  assert.deepEqual(await keysOf([unknown], again), ["k1", "k1 again"]);
  const twice = async (drafts: DecisionDrafts, send: SendAnswers) => {
    await again(drafts, send);
    await again(drafts, send);
  };
  assert.deepEqual(await keysOf([unknown, gone("Not connected", { unsent: true })], twice), ["k1", "k1 again", "k1 again"], "the first may still have arrived");
  assert.deepEqual(await keysOf([gone("Not connected", { unsent: true })], again), ["k1", "k2"], "it never left");
  assert.deepEqual(await keysOf([gone("closed")], again), ["k1", "k2"]);
  assert.deepEqual(await keysOf([unknown], (drafts, send) => drafts.answer(single, "q1", { option: "a" }, send)), ["k1", "k2"]);
});

test("what goes again is what stands on the card, and a question emptied meanwhile comes on screen instead", async () => {
  const { drafts, sends, send } = setup(gone("Not connected"), gone("Not connected"));
  await drafts.answer(several, "q1", { option: "b" }, send);
  await drafts.answer(several, "q2", { options: ["b"] }, send);
  await drafts.answer(several, "q3", "approve", send);
  drafts.fill("c1", "q1", { own: "only the centre", picked: [] });
  drafts.fill("c1", "q2", { own: "", picked: ["b", "a"] });
  await drafts.send(several, send);
  assert.deepEqual(sends.at(-1)!.answers, { q1: { text: "only the centre" }, q2: { options: ["b", "a"] }, q3: "approve" });
  drafts.fill("c1", "q2", { own: "", picked: [] });
  await drafts.send(several, send);
  assert.equal(sends.length, 2);
  assert.equal(drafts.get("c1").index, 1);
});

test("while answers are on their way nothing else is taken, also from another view of the card; another card is its own", async () => {
  const { drafts, sends } = setup();
  let arrive: (sent: Sent) => void = () => undefined;
  const send: SendAnswers = (answers, key) => {
    sends.push({ answers, key, repeated: sends.some((sent) => sent.key === key) });
    return new Promise((resolve) => {
      arrive = resolve;
    });
  };
  const sending = drafts.answer(single, "q1", { option: "a" }, send);
  await drafts.answer(single, "q1", { option: "b" }, send);
  await drafts.send(single, send);
  assert.deepEqual([sends.length, drafts.get("c1").answers], [1, { q1: { option: "a" } }]);
  drafts.fill("c2", "q1", { own: "begun", picked: [] });
  arrive(gone("closed"));
  await sending;
  assert.equal(drafts.get("c1").failure, "closed");
  assert.deepEqual([drafts.get("c2").filled.q1!.own, drafts.get("c2").failure], ["begun", undefined]);
});

test("after an unpair nothing is left, and a send still on its way brings nothing back", async () => {
  const { drafts, send } = setup(gone("closed"));
  const sending = drafts.answer(single, "q1", { text: "mine" }, send);
  drafts.clear();
  await sending;
  assert.deepEqual(drafts.get("c1"), { index: 0, answers: {}, filled: {} });
});
