// Cards that wait for the person: answered in the turn, written past, parked and answered later, and what is left of
// them when the agent's process goes away meanwhile.
import assert from "node:assert/strict";
import type { Command } from "../../src/protocol.ts";
import { askCall, card, DEV, dock, idle, lastSaid, settled, shown, status, waiting } from "./control.ts";
import { type Stage, scenario } from "./stage.ts";
import { newResults } from "./work.ts";

const answer = (request: string, answers = DEV, note?: string): Command => ({ type: "answer", request, answers, ...(note ? { note } : {}) });

/** The model asks in its first answer, then says `then`. */
async function asked(lab: Stage, id: string, call = askCall(), then = "On it.") {
  lab.plan(id, [{ text: "One question.", calls: [call] }, { text: then }]);
  await lab.send(id, { type: "prompt", message: "do the thing" });
}

const open = (lab: Stage, id: string) => lab.store.attention.openItems(id).length;
/** What the model got for its newest call. */
const result = (lab: Stage, id: string) => JSON.parse(newResults(lab.requests(id).at(-1)).at(-1)!) as Record<string, unknown>;
/** What the list of conversations says of it. */
const state = (lab: Stage, id: string) => {
  const info = lab.host.conversationInfo(id);
  return { running: info?.running, unread: info?.unread };
};

scenario("ask/answered-in-the-turn", {}, async (lab) => {
  const id = await lab.session();
  await asked(lab, id);
  const request = await card(lab, id);
  assert.deepEqual(state(lab, id), { running: true, unread: false });
  assert.equal(lab.host.isRunning(id), true);
  await lab.settles(id, async () => assert.equal(status(await lab.send(id, answer(request), "the-answer")), "accepted"));
  assert.equal(lab.requests(id).length, 2);
  assert.ok(lastSaid(lab, id).includes("dev"));
  assert.equal(status(await lab.send(id, answer(request), "the-answer")), "duplicate");
  assert.equal(status(await lab.send(id, answer(request))), "failed", "it is answered once");
  assert.deepEqual(state(lab, id), { running: false, unread: true });
  assert.equal(open(lab, id), 0);
});

scenario("ask/several-questions-with-a-note", {}, async (lab) => {
  const id = await lab.session();
  await asked(
    lab,
    id,
    askCall([
      {
        header: "Branch",
        question: "Which branch?",
        context: "Both build.",
        options: [{ label: "main", recommended: true, description: "safe" }, { label: "dev" }],
      },
      { question: "Which checks?", multiSelect: true, options: [{ label: "lint" }, { label: "tests" }, { label: "types" }] },
      { question: "Who reviews?", facts: [{ label: "Free", value: "Ada, Ben" }], options: [{ label: "Ada" }, { label: "Ben" }] },
    ]),
  );
  const request = await card(lab, id);
  const answers = [
    { header: "Branch", question: "Which branch?", answer: "main" },
    { question: "Which checks?", answer: "lint, tests" },
    { question: "Who reviews?", answer: "Skipped", skipped: true },
  ];
  await lab.settles(id, () => lab.send(id, answer(request, answers, "and squash it")));
  assert.deepEqual(result(lab, id), { ok: true, status: "answered", answers, note: "and squash it" });
});

scenario("ask/an-approval", {}, async (lab) => {
  const id = await lab.session();
  await asked(lab, id, askCall([{ kind: "approval", question: "Delete the branch?", facts: [{ label: "Branch", value: "old" }] }]));
  const request = await card(lab, id);
  const [shownCard] = dock(lab, id)?.attention ?? [];
  assert.ok(shownCard?.kind === "question");
  const [question] = shownCard.payload.questions;
  assert.deepEqual([question?.kind, question?.facts], ["approval", [{ label: "Branch", value: "old" }]], "the person sees what they approve");
  const declined = [{ question: "Delete the branch?", answer: "Decline" }];
  await lab.settles(id, () => lab.send(id, answer(request, declined)));
  assert.deepEqual(result(lab, id).answers, declined);
});

scenario("ask/a-question-that-is-none", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [
    { calls: [askCall([{ question: "Only one way?", options: [{ label: "yes" }] }])] },
    { calls: [askCall([{ question: " ", options: [{ label: "a" }, { label: "b" }] }])] },
    { text: "Never mind." },
  ]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "ask badly" }));
  assert.equal(open(lab, id), 0);
  assert.deepEqual(
    lab
      .requests(id)
      .slice(1)
      .map((request) => JSON.parse(newResults(request)[0]!).ok),
    [false, false],
    "the model is told that it asked nothing",
  );
});

scenario("ask/two-cards-at-once", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ calls: [askCall(), askCall([{ question: "And who?", options: [{ label: "Ada" }, { label: "Ben" }] }])] }, { text: "On it." }]);
  await lab.send(id, { type: "prompt", message: "ask twice" });
  const first = await card(lab, id);
  await lab.until(() => lab.seen(id, "tool_execution_end") > 0, "the second call to be refused");
  await lab.settles(id, () => lab.send(id, answer(first)));
  const [branch, who] = newResults(lab.requests(id).at(-1)).map((text) => JSON.parse(text));
  assert.deepEqual([branch.answers, who.ok], [DEV, false], "one card at a time: the model is told to ask in one call");
  assert.equal(open(lab, id), 0);
});

scenario("ask/written-past", {}, async (lab) => {
  const id = await lab.session();
  await asked(lab, id);
  const request = await card(lab, id);
  const before = lab.seen(id, "agent_settled");
  assert.equal(status(await lab.send(id, { type: "follow_up", message: "neither, use release" })), "accepted");
  await settled(lab, id, before);
  assert.equal(open(lab, id), 0);
  assert.equal(status(await lab.send(id, answer(request))), "failed", "answered too late");
  assert.ok(lastSaid(lab, id).includes("neither, use release"));
  assert.equal(lab.requests(id).length, 2, "the turn goes on with it");
});

scenario("ask/written-past-with-a-steer", {}, async (lab) => {
  const id = await lab.session();
  await asked(lab, id);
  await card(lab, id);
  const before = lab.seen(id, "agent_settled");
  assert.equal(status(await lab.send(id, { type: "steer", message: "just pick one" })), "accepted");
  await settled(lab, id, before);
  assert.equal(open(lab, id), 0);
  assert.ok(lastSaid(lab, id).includes("just pick one"));
  assert.equal(lab.requests(id).length, 2);
});

// Someone wrote before the question came: the card gives way at once instead of holding the message back.
scenario("ask/with-a-message-already-waiting", {}, async (lab) => {
  const id = await lab.session();
  const go = Promise.withResolvers<void>();
  lab.plan(id, [{ text: ["Let me ask", "."], hold: go.promise, calls: [askCall()] }, { text: "Fine." }]);
  await lab.send(id, { type: "prompt", message: "do the thing" });
  await lab.until(() => lab.seen(id, "message_update") > 0, "the answer to start");
  const before = lab.seen(id, "agent_settled");
  await lab.send(id, { type: "follow_up", message: "use main by the way" });
  go.resolve();
  await settled(lab, id, before);
  assert.equal(open(lab, id), 0);
  assert.equal(result(lab, id).status, "superseded");
  assert.ok(lastSaid(lab, id).includes("use main by the way"));
});

// An assistant's message is not the person's: it waits, and the card stays.
scenario("ask/a-message-from-an-assistant-waits", {}, async (lab) => {
  const id = await lab.session();
  await asked(lab, id);
  const request = await card(lab, id);
  await lab.host.command("peer-1", id, { type: "follow_up", message: "a note from Gooko" }, undefined, { kind: "assistant", conversationId: lab.main });
  assert.equal(lab.host.askWaiting(id), request);
  assert.equal(waiting(lab, id).length, 1);
  await lab.settles(id, () => lab.send(id, answer(request)));
});

scenario("ask/parked-and-answered-later", { host: { askWaitMs: 200 } }, async (lab) => {
  const id = await lab.session();
  await asked(lab, id);
  const request = await card(lab, id, false);
  assert.deepEqual(state(lab, id), { running: false, unread: true });
  assert.equal(lab.requests(id).length, 1, "the turn ended without another word");
  assert.equal(lab.store.conversation(id)?.unread, true);
  await lab.settles(id, async () => assert.equal(status(await lab.send(id, answer(request, DEV, "but be quick"))), "accepted"));
  assert.equal(open(lab, id), 0);
  assert.deepEqual(result(lab, id), { ok: true, status: "answered", answers: DEV, note: "but be quick" });
});

scenario("ask/parked-and-written-past", { host: { askWaitMs: 200 } }, async (lab) => {
  const id = await lab.session();
  await asked(lab, id);
  const request = await card(lab, id, false);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "forget the question" }));
  assert.equal(open(lab, id), 0);
  assert.ok(lastSaid(lab, id).includes("forget the question"));
  assert.equal(status(await lab.send(id, answer(request))), "failed", "answered too late");
});

scenario("ask/parked-when-an-update-holds-new-work", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ calls: [askCall()] }]);
  await lab.send(id, { type: "prompt", message: "do the thing" });
  await card(lab, id);
  lab.host.holdAsks(true);
  const request = await card(lab, id, false);
  // Held, a new question parks at once too.
  lab.plan(id, [{ calls: [askCall()] }]);
  await lab.settles(id, () => lab.send(id, answer(request)));
  await card(lab, id, false);
  lab.host.holdAsks(false);
  assert.equal(open(lab, id), 1);
});

scenario("ask/two-devices-answer", {}, async (lab) => {
  const id = await lab.session();
  await asked(lab, id);
  const request = await card(lab, id);
  const phone = { ...lab.client, deviceId: "lab-phone", deviceName: "Lab Phone", platform: "ios" as const, isLocal: false };
  await lab.settles(id, async () => {
    const acks = await Promise.all([
      lab.host.command("mac-1", id, answer(request), lab.client),
      lab.host.command("phone-1", id, answer(request, [{ question: "Which branch?", answer: "main" }]), phone),
    ]);
    assert.deepEqual(acks.map(status), ["accepted", "failed"]);
  });
  assert.ok(!lastSaid(lab, id).includes('\\"answer\\":\\"main\\"'), "the model got one answer");
});

scenario("ask/two-devices-answer-a-parked-one", { host: { askWaitMs: 200 } }, async (lab) => {
  const id = await lab.session();
  await asked(lab, id);
  const request = await card(lab, id, false);
  await lab.settles(id, async () => {
    const acks = await Promise.all([
      lab.host.command("mac-1", id, answer(request), lab.client),
      lab.host.command("phone-1", id, answer(request, [{ question: "Which branch?", answer: "main" }]), { ...lab.client, deviceId: "lab-phone" }),
    ]);
    assert.deepEqual(acks.map(status), ["accepted", "failed"]);
  });
  assert.equal(shown(lab, id).filter((line) => line.startsWith("user")).length, 1, "the answer is the card's result, not a message of its own");
  assert.ok(!lastSaid(lab, id).includes('\\"answer\\":\\"main\\"'), "the model got one answer");
});

scenario("ask/the-agent-dies-while-a-card-waits", {}, async (lab) => {
  const id = await lab.session();
  await asked(lab, id);
  await card(lab, id);
  // The words before the card are Gooko's by then, not only in the agent that is about to go.
  await lab.until(() => lab.watch(id).some((frame) => frame.t === "entry" && frame.entry.kind === "assistant"), "what it said to be stored");
  lab.host.kill(id);
  await lab.until(() => !lab.host.isBusy(id), "the loss to be noticed");
  // Nobody waits any more, but the question still stands.
  const request = await card(lab, id, false);
  assert.deepEqual(state(lab, id), { running: false, unread: true });
  assert.equal(open(lab, id), 1);
  await lab.settles(id, async () => assert.equal(status(await lab.send(id, answer(request))), "accepted"));
  assert.equal(open(lab, id), 0);
  assert.ok(lastSaid(lab, id).includes("dev"));
});

scenario("ask/the-agent-restarts-while-a-card-is-parked", { host: { askWaitMs: 200 } }, async (lab) => {
  const id = await lab.session();
  await asked(lab, id);
  const request = await card(lab, id, false);
  await lab.restart(id);
  assert.equal(open(lab, id), 1);
  await lab.settles(id, () => lab.send(id, answer(request)));
  assert.ok(lastSaid(lab, id).includes("dev"));
});

scenario("ask/refused", {}, async (lab) => {
  const id = await lab.session();
  assert.equal(status(await lab.send(id, answer("toolu_none"))), "failed");
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "hello" }));
  assert.equal(status(await lab.send(id, answer("toolu_none"))), "failed");
  await idle(lab, id);
  assert.equal(lab.requests(id).length, 1, "no answer to nothing reaches the model");
});

const wants = (name: string) => ({ name: "request_secret", input: { name, reason: "to call the API" } });

scenario("ask/a-secret", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ text: "I need a key.", calls: [wants("EXAMPLE_TOKEN")] }]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "call the API" }));
  const requestId = await card(lab, id, false);
  assert.deepEqual(state(lab, id), { running: false, unread: true });
  // Writing does not answer it: the card stays.
  lab.plan(id, [{ text: ["Take", " your time."], gapMs: 400 }]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "one moment" }));
  assert.equal(await card(lab, id, false), requestId);
  lab.plan(id, [{ calls: [{ name: "run_with_secrets", input: { command: "echo got $EXAMPLE_TOKEN", secrets: ["EXAMPLE_TOKEN"] } }] }, { text: "It works." }]);
  await lab.settles(id, async () => {
    const value = ["lab", "value", "1234567890"].join("-");
    await lab.gooko.handle("secrets.submit", { conversationId: id, requestId, name: "EXAMPLE_TOKEN", value, scope: "session" }, "secret-1", lab.client);
  });
  assert.equal(open(lab, id), 0);
  assert.match(newResults(lab.requests(id).at(-1))[0]!, /got /, "the command had it");
  assert.ok(!JSON.stringify(lab.requests(id).map((request) => request.body)).includes("lab-value-1234567890"), "the model never sees it");
});

scenario("ask/a-secret-refused", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ calls: [wants("EXAMPLE_TOKEN"), wants("OTHER_TOKEN")] }]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "call the API" }));
  await card(lab, id, false);
  assert.equal(open(lab, id), 2);
  const cancel = async (at: number) => {
    const { id: requestId } = lab.store.attention.openItems(id)[0]!;
    await lab.gooko.handle("secrets.requests.cancel", { conversationId: id, requestId }, `cancel-${at}`, lab.client);
  };
  await cancel(1);
  assert.equal(lab.requests(id).length, 1, "it hears of them once, when all are handled");
  await lab.settles(id, () => cancel(2));
  assert.equal(open(lab, id), 0);
  assert.match(lastSaid(lab, id), /EXAMPLE_TOKEN[\s\S]*OTHER_TOKEN/);
});
