import assert from "node:assert/strict";
import test from "node:test";
import { Handoff } from "../src/conversation-handoff.ts";
import { prepareCommandInput } from "../src/conversation-input.ts";
import { beginStartingRun } from "../src/conversation-runs.ts";
import { adoptQueueUpdate, createRuntime, publicQueue } from "../src/conversation-runtime.ts";
import type { Command, InputIntent, ServerMessage } from "../src/protocol.ts";
import type { Store } from "../src/store.ts";

const fakeHome = { root: "/tmp", sessionsDir: "/tmp/sessions" };
const prompt = (message: string) => ({ type: "prompt", message }) as const;
const add = (handoff: Handoff, key: string, command: Exclude<Command, { type: "abort" }>, busy: boolean) =>
  handoff.add(Handoff.track(key, command, prepareCommandInput(fakeHome, key, "c", command, { kind: "owner" })), busy);
const keys = (handoff: Handoff) => handoff.toPublic([]).map((item) => item.key);

test("a held message starts a run when nothing else is held, and queues behind one that is", () => {
  const handoff = new Handoff();
  add(handoff, "k1", prompt("first"), false);
  add(handoff, "k2", prompt("second"), false);
  add(handoff, "k3", { type: "steer", message: "now" }, true);
  assert.deepEqual(
    handoff.toPublic([]).map((item) => [item.key, item.mode]),
    [
      ["k1", "prompt"],
      ["k2", "follow_up"],
      ["k3", "steer"],
    ],
  );
});

test("only what its person wrote is said to be theirs: an answer to a card and what Gooko sends do not cut the AI short", () => {
  const handoff = new Handoff();
  const track = (key: string, command: Exclude<Command, { type: "abort" }>, fromPerson: boolean, intent: InputIntent) =>
    handoff.add(Handoff.track(key, command, { ...prepareCommandInput(fakeHome, key, "c", command, { kind: "owner" }), intent }, fromPerson), true);
  track("own", prompt("in blue"), true, "chat");
  track("answer", prompt("Replied: Ship"), true, "answer");
  track("woken", prompt("A command ended."), false, "job");
  assert.deepEqual(
    handoff.toPublic([]).map((item) => [item.key, item.ownWords]),
    [
      ["own", true],
      ["answer", undefined],
      ["woken", undefined],
    ],
  );
});

test("one that started a run stays until its message is stored; the rest leave when handed over", () => {
  const handoff = new Handoff();
  add(handoff, "k1", prompt("first"), false);
  add(handoff, "k2", prompt("second"), false);
  handoff.started("k1");
  assert.equal(handoff.release("k1"), false);
  const queued = handoff.item("k2")!;
  assert.deepEqual(keys(handoff), ["k1", "k2"]);
  assert.deepEqual(
    handoff.toPublic([queued]).map((item) => item.key),
    ["k1"],
    "a queued one shows in the queue instead",
  );
  assert.equal(handoff.release("k2"), true);
  assert.equal(handoff.landed(["k-other"]), false, "another message was stored");
  assert.equal(handoff.landed(["k1"]), true);
  assert.deepEqual(keys(handoff), []);
});

test("one the agent takes from its queue to be read stays in the queue, once, until it is stored", () => {
  const handoff = new Handoff();
  add(handoff, "k1", prompt("first"), true);
  const first = handoff.item("k1")!;
  handoff.took(first);
  assert.equal(handoff.release("k1"), false, "taken before its sender heard that it was queued");
  assert.deepEqual([handoff.taken, keys(handoff)], [[first], []]);
  assert.equal(handoff.landed(["k1"]), true);
  handoff.took(first);
  assert.deepEqual(handoff.taken, [first], "queued for a while: nothing was held any more");
  assert.equal(handoff.landed(["k1"]), true);
  assert.deepEqual(handoff.taken, []);
});

/** A conversation between two runs in which these wait, and which run each was last said to be of. */
function betweenRuns(...waiting: string[]) {
  const runtime = createRuntime("c", false);
  const runOf: Record<string, string | null> = {};
  const store: Partial<Store> = {
    lastSeq: () => 7,
    setCommandRunId: (key, run) => {
      runOf[key] = run;
    },
  };
  const item = (key: string) => Handoff.track(key, prompt(key), prepareCommandInput(fakeHome, key, "c", prompt(key), { kind: "owner" }));
  runtime.queuedItems = waiting.map(item);
  return {
    runtime,
    runOf,
    item,
    takes: (taken: string, ...left: string[]) =>
      adoptQueueUpdate(runtime, store as Store, { taken, waiting: left.map((id) => ({ id, mode: "steer" as const })) }),
    waits: (...ids: string[]) => adoptQueueUpdate(runtime, store as Store, { waiting: ids.map((id) => ({ id, mode: "steer" as const })) }),
    shown: () => publicQueue(runtime).map(({ id }) => id),
    runs: () => runtime.runs.map(({ id, phase }) => [id, phase]),
  };
}

test("one the agent takes between two runs begins the next, and shows until it is stored; what is taken after it is of that run too", () => {
  const { runtime, runOf, takes, shown, runs } = betweenRuns("k1", "k2");
  takes("k1", "k2");
  assert.deepEqual(shown(), ["k1", "k2"]);
  assert.deepEqual(runs(), [[runOf.k1, "starting"]], "it may have a compaction to wait for");
  takes("k2");
  assert.equal(runOf.k2, runOf.k1);
  runtime.handoff.landed(["k1", "k2"]);
  assert.deepEqual(shown(), []);
});

test("a prompt on its way that counted on beginning the next run waits for the one the agent took before it", () => {
  const { runtime, runOf, item, takes, waits, runs } = betweenRuns("k1");
  const own = beginStartingRun(runtime.runs, "prompt", 7)!;
  runtime.inFlight = { item: item("k2"), runId: own.id, taken: false };
  takes("k1");
  waits("k2");
  assert.notEqual(runOf.k1, own.id);
  assert.deepEqual(runs(), [[runOf.k1, "starting"]]);
  assert.equal(runOf.k2, runOf.k1);
});

test("a settle clears only those started before it, not one a new run started meanwhile", () => {
  const handoff = new Handoff();
  add(handoff, "k1", prompt("first"), false);
  handoff.started("k1");
  const before = handoff.startedKeys();
  add(handoff, "k2", prompt("second"), false);
  handoff.started("k2");
  assert.equal(handoff.clearStarted(before), true);
  assert.deepEqual(keys(handoff), ["k2"]);
  assert.equal(handoff.clearStarted(), true, "the child is gone: all of them");
  assert.deepEqual(keys(handoff), []);
});

test("a long message is cut without splitting a surrogate pair", () => {
  const handoff = new Handoff();
  add(handoff, "k1", prompt(`${"a".repeat(7999)}😀tail`), false);
  const [item] = handoff.toPublic([]);
  assert.equal(item!.text, `${"a".repeat(7999)}…`);
  assert.doesNotThrow(() => encodeURIComponent(item!.text));
});

test("the sender hears back at once when a compaction starts before Pi has the message, and gets the outcome later", async () => {
  const handoff = new Handoff();
  let deliver: (ack: ServerMessage) => void = () => {};
  const delivery = new Promise<ServerMessage>((resolve) => {
    deliver = resolve;
  });
  const late: ServerMessage[] = [];
  const answer = handoff.answer("k1", false, delivery, (ack) => late.push(ack));
  handoff.holdAll();
  assert.deepEqual(await answer, { t: "ack", key: "k1", status: "accepted" });
  const failed: ServerMessage = { t: "ack", key: "k1", status: "failed", error: "refused" };
  deliver(failed);
  await delivery;
  assert.deepEqual(late, [failed]);
});

test("a delivery that answers before any compaction is the answer, with nothing reported later", async () => {
  const handoff = new Handoff();
  const ack: ServerMessage = { t: "ack", key: "k1", status: "accepted" };
  const late: ServerMessage[] = [];
  assert.deepEqual(await handoff.answer("k1", false, Promise.resolve(ack), (one) => late.push(one)), ack);
  handoff.holdAll();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(late, []);
});
