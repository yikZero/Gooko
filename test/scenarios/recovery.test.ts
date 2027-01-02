// What a conversation does after its agent process, or the whole server, went away: a turn cut off goes on by itself,
// nothing said is lost without a word, no command runs twice, and the next message works.
import assert from "node:assert/strict";
import type { Dock } from "../../src/protocol.ts";
import { LAB_MODEL } from "../e2e/prompt-lab.ts";
import { endFirst, openAgain, spawnServer } from "./again.ts";
import {
  askCall,
  card,
  DEV,
  dock,
  gate,
  gone,
  idle,
  midAnswer,
  release,
  runs,
  settled,
  shown,
  started,
  status,
  streamed,
  taken,
  unsent,
  waiting,
  waitingCall,
} from "./control.ts";
import { type Stage, scenario } from "./stage.ts";
import { newResults } from "./work.ts";

const LONG = "lorem ipsum dolor sit amet ".repeat(1500);

/** What was reported to the person as not delivered. */
const unread = (lab: Stage, id: string) => Boolean(lab.store.conversation(id)?.unread);
/** Ids and positions of the stored messages, hidden ones too: an app's cache is keyed by them. */
const kept = (lab: Stage, id: string) => lab.host.history(id, Number.MAX_SAFE_INTEGER, 200).map((entry) => `${entry.seq} ${entry.id}`);

/** Kills the agent process, and waits until the server noticed and the turn has gone on to its end. */
async function killed(lab: Stage, id: string) {
  const died = lab.host.pgid(id);
  lab.host.kill(id);
  await goneOn(lab, id, died);
}

/** Waits until the server noticed that the agent process `died` is gone, and the turn has gone on to its end. */
async function goneOn(lab: Stage, id: string, died: number | undefined) {
  await lab.until(() => lab.host.pgid(id) !== died, "the death to be noticed");
  await idle(lab, id);
}

async function after(lab: Stage, id: string, message = "are you there?") {
  const before = lab.requests(id).length;
  await lab.settles(id, async () => {
    const ack = await lab.send(id, { type: "prompt", message });
    assert.equal(status(ack), "accepted", JSON.stringify(ack));
  });
  assert.ok(lab.requests(id).length > before, "the model is asked");
  assert.ok(shown(lab, id).some((line) => line === `user: ${message}`));
}

scenario("recovery/killed-while-it-answers", {}, async (lab) => {
  const id = await lab.session();
  await lab.say(id, "first");
  await midAnswer(lab, id, "a long story");
  await killed(lab, id);
  assert.deepEqual(
    shown(lab, id),
    ["user: first", "assistant: echo: first", "user: a long story", "assistant: echo: a long story"],
    "the turn went on by itself",
  );
  assert.equal(unread(lab, id), true);
  await after(lab, id);
  assert.deepEqual(unsent(lab, id), []);
  assert.equal(shown(lab, id).filter((line) => line === "user: a long story").length, 1);
});

scenario("recovery/killed-before-the-first-word", {}, async (lab) => {
  const id = await lab.session();
  const held = gate();
  lab.plan(id, [{ hold: held.opened }]);
  await lab.send(id, { type: "prompt", message: "a long story" });
  // "thinking" alone is said before the model is asked: the held answer would be left for the next agent.
  await lab.until(() => lab.requests(id).length > 0 && lab.now(id)?.is === "thinking", "the model to be asked");
  await killed(lab, id);
  assert.deepEqual(shown(lab, id), ["user: a long story", "assistant: echo: a long story"]);
  assert.equal(unread(lab, id), true);
  assert.deepEqual(unsent(lab, id), []);
  await after(lab, id);
});

// The dead agent's request may still arrive, so only what holds either way is looked at.
scenario("recovery/killed-before-the-model-is-asked", {}, async (lab) => {
  const id = await lab.session();
  let died: number | undefined;
  // A request that is faster than the kill gets no answer.
  lab.api.reply = () => (died === undefined ? { hold: new Promise(() => {}) } : undefined);
  // In the very frame that says it thinks: by the next look the model would have been asked.
  lab.host.watchConversation(id, () => {
    if (died !== undefined || lab.now(id)?.is !== "thinking") return;
    died = lab.host.pgid(id);
    lab.host.kill(id);
  });
  await lab.send(id, { type: "prompt", message: "a long story" });
  await lab.until(() => died !== undefined, "it to be at work");
  await goneOn(lab, id, died);
  assert.deepEqual(shown(lab, id), ["user: a long story", "assistant: echo: a long story"], "answered by itself, and once");
  assert.equal(unread(lab, id), true);
  assert.deepEqual(unsent(lab, id), []);
  await after(lab, id);
});

scenario("recovery/killed-during-a-command", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ text: "Running it.", calls: [waitingCall("job")] }]);
  await lab.send(id, { type: "prompt", message: "run the job" });
  await started(lab, id, "job");
  await killed(lab, id);
  assert.equal(shown(lab, id).at(-1), "assistant: echo: run the job", "the turn went on by itself");
  assert.equal(unread(lab, id), true);
  const [told] = newResults(lab.requests(id).at(-1));
  assert.match(told!, /[Cc]ut off/, "the model is told that nobody knows how far the command came");
  release(lab, id, "job");
  await after(lab, id);
  assert.equal(runs(lab, id, "job"), 1, "the command is not run again");
});

scenario("recovery/killed-between-two-commands", {}, async (lab) => {
  const id = await lab.session();
  const once = { name: "bash", input: { command: "echo x >> first.ran; echo first done" } };
  lab.plan(id, [{ calls: [once, waitingCall("second")] }]);
  await lab.send(id, { type: "prompt", message: "run both" });
  await started(lab, id, "second");
  await killed(lab, id);
  release(lab, id, "second");
  await after(lab, id);
  assert.equal(runs(lab, id, "first"), 1);
  assert.equal(runs(lab, id, "second"), 1);
});

scenario("recovery/killed-with-messages-waiting", {}, async (lab) => {
  const id = await lab.session();
  await midAnswer(lab, id, "a long story");
  await lab.send(id, { type: "follow_up", message: "then this" }, "waits-1");
  await lab.send(id, { type: "steer", message: "and mind that" }, "waits-2");
  assert.deepEqual(waiting(lab, id), ["steer: and mind that", "follow_up: then this"]);
  await killed(lab, id);
  assert.deepEqual(waiting(lab, id), [], "nothing waits in the dock of a dead agent");
  assert.deepEqual(
    ["waits-1", "waits-2"].map((key) => lab.store.commandState(key)?.state),
    ["sent", "sent"],
  );
  await after(lab, id);
  assert.deepEqual(unsent(lab, id), [], "what waited was kept");
  for (const message of ["user: then this", "user: and mind that"]) assert.equal(shown(lab, id).filter((line) => line === message).length, 1, message);
  // The same key again, as an app does that never got its answer.
  assert.equal(status(await lab.send(id, { type: "follow_up", message: "then this" }, "waits-1")), "duplicate");
});

scenario("recovery/killed-while-idle", {}, async (lab) => {
  const id = await lab.session();
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "first" }));
  lab.host.markRead(id);
  const before = kept(lab, id);
  await killed(lab, id);
  assert.equal(unread(lab, id), false, "nothing was going on");
  await after(lab, id);
  assert.deepEqual(kept(lab, id).slice(0, before.length), before);
});

scenario("recovery/killed-twice-in-a-row", {}, async (lab) => {
  const id = await lab.session();
  for (const message of ["one", "two"]) {
    await midAnswer(lab, id, message);
    await killed(lab, id);
  }
  await after(lab, id);
  assert.deepEqual(
    shown(lab, id),
    ["one", "two", "are you there?"].flatMap((words) => [`user: ${words}`, `assistant: echo: ${words}`]),
  );
});

// Taken or refused depending on what the server noticed first, so only what holds either way is looked at.
scenario("recovery/killed-and-a-message-at-once", {}, async (lab) => {
  const id = await lab.session();
  await lab.say(id, "first");
  await lab.until(() => lab.log(id).view.entries.some(({ kind }) => kind === "assistant"), "the first answer to be stored");
  lab.host.kill(id);
  // Not waited for: the server may not have noticed yet.
  const ack = await lab.send(id, { type: "prompt", message: "right away" });
  if (status(ack) === "accepted")
    await lab.until(() => shown(lab, id).some((line) => line === "assistant: echo: right away") && !lab.host.isBusy(id), "the answer");
  else await after(lab, id, "once more");
  assert.ok(shown(lab, id).filter((line) => line === "user: right away").length <= 1);
});

scenario("recovery/killed-while-it-starts", {}, async (lab) => {
  const id = await lab.session();
  const sending = lab.send(id, { type: "prompt", message: "hello?" });
  let answered = false;
  void sending.finally(() => {
    answered = true;
  });
  // Every start of it is killed, until the server gives up.
  while (!answered && lab.requests(id).length === 0) {
    lab.host.kill(id);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const ack = await sending;
  assert.equal(status(ack), "failed", "the sender is told");
  assert.equal(lab.requests(id).length, 0);
  await idle(lab, id);
  await after(lab, id);
});

scenario("recovery/killed-in-gookos-own-conversation", {}, async (lab) => {
  await midAnswer(lab, lab.main, "a long story");
  await killed(lab, lab.main);
  assert.equal(unread(lab, lab.main), true);
  assert.deepEqual(shown(lab, lab.main), ["user: a long story", "assistant: echo: a long story"]);
  await after(lab, lab.main);
});

scenario("recovery/killed-while-compacting", { timeout: 180_000 }, async (lab) => {
  const id = await lab.session();
  for (let i = 0; i < 3; i += 1) await lab.say(id, `filler ${i} ${LONG}`);
  const summary = gate();
  lab.plan(id, ["Long now.", { text: ["## Goal", "\nhalf"], hold: summary.opened }]);
  lab.api.inflateNext(id, 400_000);
  const requests = lab.requests(id).length;
  await lab.send(id, { type: "prompt", message: "make it long" });
  // After the run, not in it.
  const organizes = () => lab.now(id)?.is === "organizing" && lab.log(id).view.turn?.after === undefined;
  await lab.until(() => lab.requests(id).length === requests + 2 && organizes(), "the summary's request");
  await killed(lab, id);
  assert.deepEqual(shown(lab, id).slice(-2), ["user: make it long", "assistant: Long now."]);
  await after(lab, id);
  assert.ok(!shown(lab, id).some((line) => line.startsWith("compaction")), "half a summary is not used");
  const sent = JSON.stringify(lab.requests(id).at(-1)?.body.messages);
  assert.ok(sent.includes("filler 0"), "the whole conversation is still there");
});

// --- let go between turns ---------------------------------------------------------------------------------------------

scenario("recovery/let-go-between-turns", {}, async (lab) => {
  const id = await lab.session();
  await lab.say(id, "first");
  lab.plan(id, [{ calls: [{ name: "bash", input: { command: "echo hi" } }] }, "It said hi."]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "say hi" }));
  const before = kept(lab, id);
  await lab.restart(id);
  assert.deepEqual(kept(lab, id), before);
  await after(lab, id);
  assert.deepEqual(kept(lab, id).slice(0, before.length), before);
});

scenario("recovery/asked-to-go-during-a-turn", {}, async (lab) => {
  const id = await lab.session();
  const held = await midAnswer(lab, id, "a long story");
  assert.equal(await lab.host.recycle(id), false, "it waits for the turn");
  await lab.send(id, { type: "follow_up", message: "then this" });
  const before = lab.seen(id, "ended");
  held.open();
  await settled(lab, id, before);
  assert.ok(shown(lab, id).includes("assistant: echo: then this"));
  await after(lab, id);
});

// --- the whole server -------------------------------------------------------------------------------------------------

scenario("recovery/shut-down-during-a-turn", {}, async (lab) => {
  const id = await lab.session();
  const held = await midAnswer(lab, id, "a long story");
  await lab.send(id, { type: "follow_up", message: "then this" });
  const closing = endFirst(lab);
  const refused = await lab.send(id, { type: "prompt", message: "too late" });
  assert.deepEqual(refused.t === "ack" && [refused.status, refused.restarting], ["failed", true]);
  held.open();
  await closing;
  assert.ok(streamed(lab, id).includes(", done."), "the turn ends in peace");
  assert.deepEqual(
    shown(lab, id),
    ["user: a long story", "assistant: Working on a long story, done.", "user: then this", "assistant: echo: then this"],
    "and what waited behind it is answered",
  );
  const next = openAgain(lab, [id]);
  await next.settles(id, () => next.send(id, { type: "prompt", message: "are you there?" }));
  assert.deepEqual(unsent(lab, id), []);
  assert.equal(shown(lab, id).at(-1), "assistant: echo: are you there?");
  await next.close();
});

scenario("recovery/the-next-server", {}, async (lab) => {
  const id = await lab.session();
  await lab.say(id, "first");
  lab.plan(id, [{ calls: [{ name: "bash", input: { command: "echo x >> once.ran" } }] }, "Done."]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "do it" }, "device-key"));
  await lab.say(lab.main, "and you?");
  const before = [kept(lab, id), kept(lab, lab.main)];
  await endFirst(lab);
  const next = openAgain(lab, [id, lab.main]);
  const again = (conversation: string) => next.host.history(conversation, Number.MAX_SAFE_INTEGER, 200).map((entry) => `${entry.seq} ${entry.id}`);
  // The end of the old server may add an entry nobody sees; what was there keeps its id and its place.
  assert.deepEqual(
    [again(id), again(lab.main)].map((entries, i) => entries.slice(0, before[i]!.length)),
    before,
    "an app's cache stays right",
  );
  const snapshot = next.host.snapshot(id);
  assert.ok(snapshot.t === "snapshot" && snapshot.entries.length > 0, "a device that connects gets its messages");
  assert.deepEqual([next.host.pgid(id), snapshot.state.model], [undefined, LAB_MODEL]);
  // A key the old server handled is known to the new one.
  assert.equal(status(await next.send(id, { type: "prompt", message: "do it" }, "device-key")), "duplicate");
  for (const conversation of [id, lab.main]) {
    await next.settles(conversation, () => next.send(conversation, { type: "prompt", message: "are you there?" }));
    assert.ok(JSON.stringify(lab.requests(conversation).at(-1)?.body.messages).includes(conversation === id ? "do it" : "and you?"), "it knows what was said");
  }
  assert.equal(runs(lab, id, "once"), 1);
  assert.deepEqual(again(id).slice(0, before[0]!.length), before[0]);
  await next.close();
});

scenario("recovery/a-card-answered-on-the-next-server", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ calls: [askCall()] }, "I wait for you."]);
  await lab.send(id, { type: "prompt", message: "ask me" });
  const request = await card(lab, id);
  await endFirst(lab);
  const next = openAgain(lab, [id]);
  const snapshot = next.host.snapshot(id);
  const shownDock = (snapshot.t === "snapshot" ? snapshot.dock : undefined) as Dock | undefined;
  assert.deepEqual(
    shownDock?.attention.map((item) => item.id),
    [request],
  );
  await next.settles(id, () => next.send(id, { type: "answer", request, answers: DEV }));
  assert.deepEqual(JSON.parse(newResults(lab.requests(id).at(-1))[0]!).answers, DEV);
  assert.equal(dock(lab, id)?.attention.length ?? 0, 0);
  await next.close();
});

scenario("recovery/the-server-dies-while-it-answers", {}, async (lab) => {
  const id = await lab.session();
  await lab.say(id, "first");
  const before = kept(lab, id);
  await endFirst(lab);
  const held = gate();
  lab.plan(id, [{ text: ["Once upon", " a time"], hold: held.opened }]);
  const server = spawnServer(lab);
  const requests = lab.requests(id).length;
  server.send("dying-1", id, { type: "prompt", message: "a long story" });
  await lab.until(() => lab.requests(id).length > requests && server.acks.length === 1, "the answer to start");
  server.send("dying-2", id, { type: "follow_up", message: "then this" });
  await lab.until(() => server.acks.length === 2, "the second to be taken");
  assert.deepEqual(server.acks.map(taken), ["started", "queued"]);
  await server.die();
  const next = openAgain(lab, [id]);
  assert.equal(next.host.isBusy(id), true, "the turn goes on by itself");
  await lab.until(() => !next.host.isBusy(id), "it to end");
  await next.settles(id, () => next.send(id, { type: "prompt", message: "are you there?" }));
  assert.deepEqual(shown(lab, id).slice(2), [
    "user: a long story",
    "assistant: Once upon",
    "assistant: echo: a long story",
    "user: then this",
    "assistant: echo: then this",
    "user: are you there?",
    "assistant: echo: are you there?",
  ]);
  assert.deepEqual(unsent(lab, id), []);
  assert.deepEqual(kept(lab, id).slice(0, before.length), before);
  await next.close();
});

scenario("recovery/the-server-dies-during-a-command", {}, async (lab) => {
  const id = await lab.session();
  await endFirst(lab);
  lab.plan(id, [{ calls: [waitingCall("job")] }]);
  const server = spawnServer(lab);
  server.send("dying-1", id, { type: "prompt", message: "run the job" });
  const pid = await started(lab, id, "job");
  await server.die();
  assert.ok(await gone(pid), "the command ends with the server");
  release(lab, id, "job");
  const next = openAgain(lab, [id]);
  await lab.until(() => !next.host.isBusy(id), "the turn to go on and end");
  assert.match(newResults(lab.requests(id).at(-1))[0]!, /aborted|cut off/i, "the model is told that it was cut off");
  assert.equal(shown(lab, id).at(-1), "assistant: echo: run the job");
  await next.settles(id, () => next.send(id, { type: "prompt", message: "are you there?" }));
  assert.equal(shown(lab, id).at(-1), "assistant: echo: are you there?");
  assert.equal(runs(lab, id, "job"), 1, "the command is not run again");
  await next.close();
});
