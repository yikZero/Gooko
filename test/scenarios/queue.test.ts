// Messages written while a turn runs: how they wait, how a person changes them, and how each reaches the model.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CommandInputMeta } from "../../src/conversation-input.ts";
import { ingestUploadedTempFile } from "../../src/files/ingest.ts";
import type { Command, ServerMessage } from "../../src/protocol.ts";
import { savePersonSettings } from "../../src/settings.ts";
import {
  dock,
  gate,
  idle,
  lastSaid,
  midAnswer,
  queued,
  release,
  settled,
  shown,
  started,
  status,
  stops,
  streamed,
  taken,
  unsent,
  waiting,
  waitingCall,
} from "./control.ts";
import { type Stage, scenario } from "./stage.ts";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

/** A file the person attached in their app. */
async function attach(lab: Stage, id: string, name: string, bytes: string | Buffer) {
  const dir = join(lab.root, "uploads");
  mkdirSync(dir, { recursive: true });
  const tmpPath = join(dir, name);
  writeFileSync(tmpPath, bytes);
  const { id: file } = await ingestUploadedTempFile(lab.home, lab.store.files.db, { tmpPath, conversationId: id, name, purpose: "attachment" });
  return { id: file, name };
}

/** What Stop or a cleared queue gives back, by its words. */
const givenBack = (ack: ServerMessage) => (ack.t === "ack" ? ack.dropped?.map((item) => item.text) : undefined);

/** The person's messages the conversation holds, in order. */
const said = (lab: Stage, id: string) => shown(lab, id).flatMap((line) => (line.startsWith("user: ") ? [line.slice(6)] : []));

scenario("queue/follow-ups-in-order", {}, async (lab) => {
  const id = await lab.session();
  // The person has what they send mid-turn wait for the end.
  savePersonSettings(lab.home, lab.client.userId, { midTurn: "follow_up" });
  const held = await midAnswer(lab, id, "first thing");
  const acks: ServerMessage[] = [];
  acks.push(await lab.send(id, { type: "follow_up", message: "second thing" }));
  // The composer's plain send goes where they chose.
  acks.push(await lab.send(id, { type: "prompt", message: "third thing" }));
  acks.push(await lab.send(id, { type: "follow_up", message: "第四件事" }));
  assert.deepEqual(acks.map(taken), ["queued", "queued", "queued"]);
  assert.deepEqual(waiting(lab, id), ["follow_up: second thing", "follow_up: third thing", "follow_up: 第四件事"]);
  const before = lab.seen(id, "ended");
  held.open();
  await settled(lab, id, before);
  assert.deepEqual(said(lab, id), ["first thing", "second thing", "third thing", "第四件事"]);
  assert.equal(lab.requests(id).length, 4, "each has an answer of its own");
  assert.equal(lab.seen(id, "ended") - before, 1, "the person hears once that all is done");
});

scenario("queue/plain-sends-join-the-turn-together", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ calls: [waitingCall("one")] }, { text: "Read all of it." }, { text: "And the report." }]);
  await lab.send(id, { type: "prompt", message: "run it" });
  await started(lab, id, "one");
  const acks: ServerMessage[] = [];
  // An assistant's report is not to change what the turn is doing: it waits for the end, whatever the person chose.
  const from = { kind: "assistant", conversationId: lab.main } as const;
  acks.push((await lab.host.command("report", id, { type: "prompt", message: "a report" }, undefined, from)) as ServerMessage);
  for (const message of ["the first", "the second", "the third"]) acks.push(await lab.send(id, { type: "prompt", message }));
  assert.deepEqual(acks.map(taken), ["queued", "steered", "steered", "steered"]);
  const before = lab.seen(id, "ended");
  release(lab, id, "one");
  await settled(lab, id, before);
  assert.deepEqual(said(lab, id).slice(0, 4), ["run it", "the first", "the second", "the third"]);
  assert.match(said(lab, id)[4] ?? "", /a report/);
  const [, second, third, ...rest] = lab.requests(id).map(({ body }) => JSON.stringify(body.messages));
  assert.ok(
    ["the first", "the second", "the third"].every((words) => second!.includes(words)),
    "one request for the three",
  );
  assert.ok(!second!.includes("a report") && third!.includes("a report"));
  assert.equal(rest.length, 0);
});

scenario("queue/steer-before-follow-ups", {}, async (lab) => {
  const id = await lab.session();
  const held = await midAnswer(lab, id, "start");
  await lab.send(id, { type: "follow_up", message: "later one" });
  assert.equal(taken(await lab.send(id, { type: "steer", message: "now one" })), "steered");
  await lab.send(id, { type: "steer", message: "now two" });
  await lab.send(id, { type: "follow_up", message: "later two" });
  assert.deepEqual(waiting(lab, id), ["steer: now one", "steer: now two", "follow_up: later one", "follow_up: later two"]);
  const before = lab.seen(id, "ended");
  held.open();
  await settled(lab, id, before);
  assert.deepEqual(said(lab, id), ["start", "now one", "now two", "later one", "later two"]);
});

scenario("queue/steer-between-tool-calls", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [
    { text: "Two commands.", calls: [waitingCall("one"), { name: "bash", input: { command: "echo two" } }] },
    { calls: [{ name: "bash", input: { command: "echo three" } }] },
    { text: "Read what you wrote." },
    { text: "And the later one." },
  ]);
  await lab.send(id, { type: "prompt", message: "run things" });
  await started(lab, id, "one");
  await lab.send(id, { type: "follow_up", message: "after all that" });
  await lab.send(id, { type: "steer", message: "use the other folder" });
  const before = lab.seen(id, "ended");
  release(lab, id, "one");
  await settled(lab, id, before);
  const second = JSON.stringify(lab.requests(id)[1]?.body.messages);
  assert.ok(second.includes("one finished") && second.includes("two") && second.includes("use the other folder"), "the steer went with the results");
  assert.ok(!second.includes("after all that"), "the follow-up waited");
});

scenario("queue/changed-by-the-person", {}, async (lab) => {
  const id = await lab.session();
  const held = await midAnswer(lab, id, "begin");
  for (const message of ["alpha", "bravo", "charlie", "delta", "echo"]) await lab.send(id, { type: "follow_up", message });
  const ids = Object.fromEntries((dock(lab, id)?.queue ?? []).map((item) => [item.text, item.id]));
  // Whether each change came too late.
  const late: boolean[] = [];
  const change = async (action: Parameters<typeof lab.host.updateQueue>[1]) => {
    late.push((await lab.host.updateQueue(id, action)).alreadySent === true);
  };
  await change({ action: "delete", itemId: ids.bravo! });
  await change({ action: "edit", itemId: ids.charlie!, text: "  charlie, but better  " });
  await change({ action: "reorder", itemIds: [ids.echo!, "q-unknown", ids.alpha!] });
  await change({ action: "steer_now", itemId: ids.delta! });
  await change({ action: "steer_now", itemId: ids.delta! });
  await change({ action: "delete", itemId: ids.bravo! });
  assert.deepEqual(late, [false, false, false, false, false, true], "only what is gone cannot be deleted");
  assert.deepEqual(waiting(lab, id), ["steer: delta", "follow_up: echo", "follow_up: alpha", "follow_up: charlie, but better"]);
  // The ones left keep their ids, so an app's row stays the row it was.
  for (const text of ["delta", "echo", "alpha"]) assert.equal(queued(lab, id, text), ids[text]);
  assert.equal(queued(lab, id, "charlie"), ids.charlie);
  // Emptied, it is deleted.
  await lab.host.updateQueue(id, { action: "edit", itemId: ids.alpha!, text: "   " });
  const before = lab.seen(id, "ended");
  held.open();
  await settled(lab, id, before);
  assert.deepEqual(said(lab, id), ["begin", "delta", "echo", "charlie, but better"]);
});

scenario("queue/cleared", {}, async (lab) => {
  const id = await lab.session();
  const held = await midAnswer(lab, id, "begin");
  await lab.send(id, { type: "steer", message: "on its way" });
  await lab.send(id, { type: "follow_up", message: "not this" });
  await lab.send(id, { type: "follow_up", message: "nor this" });
  const kept = await lab.host.updateQueue(id, { action: "clear_all", keepSteer: true });
  assert.deepEqual(waiting(lab, id), ["steer: on its way"]);
  assert.deepEqual(
    kept.removed?.map((item) => item.text),
    ["not this", "nor this"],
  );
  await lab.send(id, { type: "follow_up", message: "one more" });
  const cleared = async () => (await lab.host.updateQueue(id, { action: "clear_all" })).removed?.map((item) => item.text);
  assert.deepEqual(await cleared(), ["on its way", "one more"]);
  assert.deepEqual(await cleared(), []);
  const before = lab.seen(id, "ended");
  held.open();
  await settled(lab, id, before);
  assert.deepEqual(said(lab, id), ["begin"]);
  // Nothing runs: there is no queue to change.
  assert.deepEqual(await cleared(), []);
  assert.equal((await lab.host.updateQueue(id, { action: "delete", itemId: "q-gone" })).alreadySent, true);
});

scenario("queue/changed-after-it-was-delivered", {}, async (lab) => {
  const id = await lab.session();
  const held = await midAnswer(lab, id, "begin");
  await lab.send(id, { type: "follow_up", message: "next" });
  await lab.send(id, { type: "follow_up", message: "last" });
  const [next, last] = [queued(lab, id, "next"), queued(lab, id, "last")];
  const second = gate();
  lab.plan(id, [{ text: ["Answering next", "."], hold: second.opened }]);
  held.open();
  await lab.until(() => streamed(lab, id).includes("Answering next"), "the first queued one to be answered");
  const late = await lab.host.updateQueue(id, { action: "edit", itemId: next, text: "too late" });
  assert.equal(late.alreadySent, true);
  assert.equal((await lab.host.updateQueue(id, { action: "edit", itemId: last, text: "last, changed" })).alreadySent, false);
  const before = lab.seen(id, "ended");
  second.open();
  await settled(lab, id, before);
  assert.deepEqual(said(lab, id), ["begin", "next", "last, changed"]);
});

// Which of the two comes first is the machine's: either way the message is answered once, as it was or as changed.
scenario("queue/changed-while-it-is-delivered", {}, async (lab) => {
  const id = await lab.session();
  for (let round = 0; round < 6; round += 1) {
    const held = await midAnswer(lab, id, `round ${round}`);
    await lab.send(id, { type: "follow_up", message: `old ${round}` });
    await lab.send(id, { type: "follow_up", message: `other ${round}` });
    const itemId = queued(lab, id, `old ${round}`);
    const before = lab.seen(id, "ended");
    held.open();
    if (round % 2 === 1) await new Promise((resolve) => setTimeout(resolve, 15 * round));
    const changed = lab.host.updateQueue(id, { action: "edit", itemId, text: `new ${round}` });
    await settled(lab, id, before);
    const { alreadySent } = await changed;
    await idle(lab, id);
    const mine = said(lab, id).filter((text) => text.endsWith(` ${round}`));
    assert.deepEqual([...mine].sort(), [alreadySent ? `old ${round}` : `new ${round}`, `other ${round}`, `round ${round}`].sort());
  }
});

scenario("queue/a-skill-command", {}, async (lab) => {
  const id = await lab.session();
  const held = await midAnswer(lab, id, "begin");
  assert.equal(taken(await lab.send(id, { type: "follow_up", message: "/skill:lab-repo-skill on the parser" })), "queued");
  await lab.send(id, { type: "follow_up", message: "plain after it" });
  assert.deepEqual(waiting(lab, id), ["follow_up: /skill:lab-repo-skill on the parser", "follow_up: plain after it"]);
  // Changing another one puts the queue back: the command is still one message, in the person's words.
  await lab.host.updateQueue(id, { action: "edit", itemId: queued(lab, id, "plain"), text: "plain, changed" });
  assert.deepEqual(waiting(lab, id), ["follow_up: /skill:lab-repo-skill on the parser", "follow_up: plain, changed"]);
  lab.plan(id, ["The parser it is.", "Plain.", "Now."]);
  const before = lab.seen(id, "ended");
  held.open();
  await settled(lab, id, before);
  assert.ok(JSON.stringify(lab.requests(id)[1]?.body.messages).includes("LAB-SKILL-BODY lab-repo-skill"), "the model got the skill itself");
  // Sent to an idle conversation, and given back by Stop.
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "/skill:lab-repo-skill now" }));
  await midAnswer(lab, id, "again");
  await lab.send(id, { type: "follow_up", message: "/skill:lab-shared-skill later" });
  assert.deepEqual(givenBack(await lab.send(id, { type: "abort" })), ["/skill:lab-shared-skill later"]);
  await idle(lab, id);
  const typed = ["begin", "/skill:lab-repo-skill on the parser", "plain, changed", "/skill:lab-repo-skill now", "again"];
  assert.deepEqual(said(lab, id), typed, "the person reads what they typed, not the skill");
});

scenario("queue/an-unknown-command", {}, async (lab) => {
  const id = await lab.session();
  for (const message of ["/no-such-command here", "/skill:no-such-skill here"]) {
    await lab.settles(id, async () => assert.equal(taken(await lab.send(id, { type: "prompt", message })), "started"));
    assert.ok(lastSaid(lab, id).includes(message), "the model gets it as it was typed");
  }
  assert.deepEqual(said(lab, id), ["/no-such-command here", "/skill:no-such-skill here"]);
});

scenario("queue/files-and-a-quote", {}, async (lab) => {
  const id = await lab.session();
  const notes = await attach(lab, id, "notes.txt", "some notes\n");
  const picture = await attach(lab, id, "picture.png", PNG);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "look at this", fileIds: [notes] }));
  const held = await midAnswer(lab, id, "begin");
  await lab.send(id, { type: "follow_up", message: "what is on it?", fileIds: [picture] });
  await lab.send(id, { type: "follow_up", message: "why?", quote: { text: "echo: look\nat this", seq: 2 } });
  await lab.send(id, { type: "steer", message: "", fileIds: [notes, picture] });
  const parts = (item: { text: string; files?: readonly { name: string }[]; quote?: { text: string } }) => [
    item.text,
    (item.files ?? []).map((file) => file.name),
    item.quote?.text,
  ];
  const quoted = "echo: look\nat this";
  assert.deepEqual(dock(lab, id)?.queue.map(parts), [
    ["", ["notes.txt", "picture.png"], undefined],
    ["what is on it?", ["picture.png"], undefined],
    ["why?", [], quoted],
  ]);
  // An edit of the words keeps the quote; one of the files replaces them.
  await lab.host.updateQueue(id, { action: "edit", itemId: queued(lab, id, "why?"), text: "why, really?" });
  await lab.host.updateQueue(id, { action: "edit", itemId: queued(lab, id, "what is"), text: "what is in them?", fileIds: [notes] });
  const before = lab.seen(id, "ended");
  held.open();
  await settled(lab, id, before);
  const sent = lab.host.history(id, Number.MAX_SAFE_INTEGER, 200).flatMap((entry) => (entry.kind === "user" ? [parts(entry)] : []));
  assert.deepEqual(sent.slice(2), [
    ["", ["notes.txt", "picture.png"], undefined],
    ["what is in them?", ["notes.txt"], undefined],
    ["why, really?", [], quoted],
  ]);
  const [withPicture, withNotes, withQuote] = lab
    .requests(id)
    .slice(2)
    .map((request) =>
      JSON.stringify(
        (request.body.messages as { role: string }[]).findLast((message) => message.role === "user" && JSON.stringify(message).includes("gooko:cmd")),
      ),
    );
  assert.ok(withPicture?.includes('"type":"image"') && withPicture.includes("notes.txt"));
  assert.ok(withNotes?.includes("notes.txt") && !withNotes.includes("picture.png"));
  assert.ok(withQuote?.includes("> echo: look\\n> at this") && withQuote.includes("why, really?"));
  const nobodys = { id: "0".repeat(64), name: "nothing.txt" };
  assert.equal(status(await lab.send(id, { type: "prompt", message: "this one", fileIds: [nobodys] })), "failed", "a file nobody uploaded");
});

scenario("queue/the-same-key-twice", {}, async (lab) => {
  const id = await lab.session();
  const held = await midAnswer(lab, id, "begin");
  const once: Command = { type: "follow_up", message: "only once" };
  const both = await Promise.all([lab.send(id, once, "same-key"), lab.send(id, once, "same-key")]);
  assert.deepEqual(both.map(status), ["accepted", "duplicate"]);
  const before = lab.seen(id, "ended");
  held.open();
  await settled(lab, id, before);
  assert.equal(status(await lab.send(id, once, "same-key")), "duplicate", "nor once it is answered");
  await idle(lab, id);
  assert.deepEqual(said(lab, id), ["begin", "only once"]);
});

scenario("queue/follow-up-and-steer-while-idle", {}, async (lab) => {
  const id = await lab.session();
  // Nothing has run yet, then nothing runs now: both start a turn.
  await lab.settles(id, async () => assert.equal(taken(await lab.send(id, { type: "follow_up", message: "a follow-up first" })), "started"));
  await lab.settles(id, async () => assert.equal(taken(await lab.send(id, { type: "steer", message: "a steer into nothing" })), "started"));
  assert.deepEqual(said(lab, id), ["a follow-up first", "a steer into nothing"]);
});

scenario("queue/only-while-running", {}, async (lab) => {
  const id = await lab.session();
  const meta: CommandInputMeta = { onlyIfRunning: true };
  // How another assistant sends one that is only worth something now (`send_to_task` with only_if_running).
  const send = (key: string, message: string) =>
    lab.host.command(key, id, { type: "steer", message }, undefined, { kind: "assistant", conversationId: lab.main }, false, meta);
  assert.equal(taken(await send("only-1", "nobody home")), "failed");
  const held = await midAnswer(lab, id, "begin");
  assert.equal(taken(await send("only-2", "in time")), "steered");
  const before = lab.seen(id, "ended");
  held.open();
  await settled(lab, id, before);
  assert.equal(taken(await send("only-3", "too late")), "failed");
  assert.deepEqual(said(lab, id), ["begin", "in time"]);
});

scenario("queue/after-the-provider-refuses", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ calls: [waitingCall("one")] }, { status: 400, error: { type: "invalid_request_error", message: "mock: not like this" } }]);
  await lab.send(id, { type: "prompt", message: "run it" });
  await started(lab, id, "one");
  await lab.send(id, { type: "steer", message: "a steer" });
  await lab.send(id, { type: "follow_up", message: "a follow-up" });
  await lab.send(id, { type: "follow_up", message: "another follow-up" });
  const before = lab.seen(id, "ended");
  release(lab, id, "one");
  await settled(lab, id, before);
  assert.deepEqual(waiting(lab, id), []);
  assert.equal(lab.seen(id, "ended") - before, 1);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "go on" }));
  assert.deepEqual(said(lab, id), ["run it", "a steer", "a follow-up", "another follow-up", "go on"], "what waited goes on after the failure");
  assert.deepEqual(stops(lab, id), ["end", "error", "end", "end", "end"]);
});

scenario("queue/after-stop", {}, async (lab) => {
  const id = await lab.session();
  await midAnswer(lab, id, "begin");
  await lab.send(id, { type: "follow_up", message: "mine, later" }, "later-key");
  await lab.send(id, { type: "steer", message: "mine, now" });
  // Another assistant's message is not the person's to get back.
  await lab.host.command("peer-1", id, { type: "follow_up", message: "from Gooko" }, undefined, { kind: "assistant", conversationId: lab.main });
  assert.deepEqual(givenBack(await lab.send(id, { type: "abort" })), ["mine, later", "mine, now"]);
  await idle(lab, id);
  assert.deepEqual(waiting(lab, id), []);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "something new" }));
  assert.deepEqual(said(lab, id), ["begin", "something new"]);
  const given = unsent(lab, id);
  assert.deepEqual(given.map(({ text }) => text).sort(), ["mine, later", "mine, now"]);
  const asked = lab.requests(id).length;
  const again = await lab.send(id, { type: "follow_up", message: "mine, later" }, "later-key");
  // It is with its person already: told "failed", the device would put it into the draft a second time.
  assert.equal(status(again), "duplicate");
  await idle(lab, id);
  assert.deepEqual(said(lab, id), ["begin", "something new"], "a key sent again after Stop does not bring its message back");
  assert.deepEqual([waiting(lab, id), lab.requests(id).length], [[], asked]);
  assert.deepEqual(unsent(lab, id), given, "and it is given back once");
});

// How far each message has got when Stop comes is the machine's: none is with the model and in the draft, or in neither.
scenario("queue/stopped-as-it-comes", {}, async (lab) => {
  const id = await lab.session();
  const back: string[] = [];
  for (let round = 0; round < 12; round += 1) {
    await midAnswer(lab, id, `round ${round}`);
    // As the server has it from a device, which hears "accepted" when its message has to wait.
    const send = (n: number) =>
      lab.host.command(`${round}.${n}`, id, { type: n === 1 ? "steer" : "follow_up", message: `message ${round}.${n}` }, lab.client, undefined, true);
    const sent = [0, 1, 2].map(send);
    await new Promise((resolve) => setTimeout(resolve, round % 6));
    const dropped = givenBack(await lab.send(id, { type: "abort" })) ?? [];
    assert.deepEqual(
      unsent(lab, id)
        .map(({ text }) => text)
        .sort(),
      dropped.toSorted(),
      "what is given back is all in the answer",
    );
    assert.deepEqual((await Promise.all(sent)).map(status), ["accepted", "accepted", "accepted"], "no sender puts it back as well");
    await idle(lab, id);
    assert.deepEqual(
      unsent(lab, id)
        .map(({ text }) => text)
        .sort(),
      dropped.toSorted(),
      "and nothing comes after it",
    );
    lab.host.dismissInterrupted(
      id,
      lab.store.unsentMessages(id).map((message) => message.id),
    );
    back.push(...dropped);
  }
  const all = Array.from({ length: 12 }, (_, round) => [0, 1, 2].map((n) => `message ${round}.${n}`)).flat();
  assert.deepEqual([...back, ...said(lab, id).filter((text) => text.startsWith("message"))].sort(), all.toSorted(), "each is in one place");
});

scenario("queue/an-assistants-message", {}, async (lab) => {
  const id = await lab.session();
  const held = await midAnswer(lab, id, "begin");
  await lab.host.command("peer-1", id, { type: "follow_up", message: "from Gooko" }, undefined, { kind: "assistant", conversationId: lab.main });
  await lab.send(id, { type: "follow_up", message: "mine" });
  const theirs = queued(lab, id, "from Gooko");
  // Not the person's to change, whatever an app sends.
  const deleted = await lab.host.updateQueue(id, { action: "delete", itemId: theirs });
  const edited = await lab.host.updateQueue(id, { action: "edit", itemId: theirs, text: "changed" });
  const hurried = await lab.host.updateQueue(id, { action: "steer_now", itemId: theirs });
  assert.deepEqual([deleted.alreadySent, edited.alreadySent, hurried.alreadySent], [true, true, true]);
  await lab.host.updateQueue(id, { action: "reorder", itemIds: [queued(lab, id, "mine"), theirs] });
  assert.deepEqual(waiting(lab, id), ["follow_up: from Gooko", "follow_up: mine"]);
  assert.deepEqual(
    (await lab.host.updateQueue(id, { action: "clear_all" })).removed?.map((item) => item.text),
    ["mine"],
  );
  assert.equal(waiting(lab, id).length, 1);
  const before = lab.seen(id, "ended");
  held.open();
  await settled(lab, id, before);
  assert.deepEqual(said(lab, id), ["begin", "from Gooko"]);
});

scenario("queue/sent-at-once-to-a-cold-conversation", {}, async (lab) => {
  const id = await lab.session();
  const first = gate();
  lab.plan(id, [{ text: ["First", "."], hold: first.opened }]);
  const before = lab.seen(id, "ended");
  const acks = await Promise.all(["one", "two", "three"].map((message) => lab.send(id, { type: "prompt", message })));
  assert.deepEqual(acks.map(taken), ["started", "steered", "steered"]);
  // The answer gives way to them: its gate stays closed.
  await settled(lab, id, before);
  assert.deepEqual(said(lab, id), ["one", "two", "three"]);
});

scenario("queue/in-gookos-own-conversation", {}, async (lab) => {
  const held = await midAnswer(lab, lab.main, "begin");
  await lab.send(lab.main, { type: "follow_up", message: "and this" });
  await lab.send(lab.main, { type: "steer", message: "quickly" });
  const before = lab.seen(lab.main, "ended");
  held.open();
  await settled(lab, lab.main, before);
  assert.ok(lastSaid(lab, lab.main).includes("and this"));
  assert.deepEqual(said(lab, lab.main), ["begin", "quickly", "and this"]);
});

scenario("queue/waiting-for-room", { host: { maxProcesses: 1 } }, async (lab) => {
  const first = await lab.session("First session");
  const second = await lab.session("Second session");
  const held = await midAnswer(lab, first, "begin");
  // As a device sends it: answered at once, it waits for its turn on the server.
  const send = (key: string, message: string) => lab.host.command(key, second, { type: "prompt", message }, lab.client, { kind: "owner" }, true);
  assert.equal(status(await send("slot-1", "my turn?")), "accepted");
  assert.equal(status(await send("slot-2", "and me")), "accepted");
  assert.equal(lab.requests(second).length, 0);
  assert.equal(lab.host.isRunning(second), false);
  const before = lab.seen(second, "ended");
  held.open();
  await settled(lab, second, before);
  await idle(lab, first);
  assert.deepEqual(said(lab, second), ["my turn?", "and me"]);
  // Stopped while it waits, it never runs.
  const again = await midAnswer(lab, first, "busy again");
  await send("slot-3", "forget me");
  assert.deepEqual(givenBack(await lab.send(second, { type: "abort" })), ["forget me"]);
  await lab.until(() => unsent(lab, second).length > 0, "the message to be given back");
  again.open();
  await idle(lab, first);
  await idle(lab, second);
  assert.deepEqual(said(lab, second), ["my turn?", "and me"]);
});

scenario("queue/refused", {}, async (lab) => {
  const id = await lab.session();
  assert.equal(status(await lab.host.command("r-1", "session-nowhere", { type: "prompt", message: "hello" }, lab.client)), "failed");
  const chinese = { ...lab.client, language: "zh-CN" as const };
  const refused = await lab.host.command("r-2", "session-nowhere", { type: "prompt", message: "你好" }, chinese);
  assert.match(refused.t === "ack" ? (refused.error ?? "") : "", /\p{Script=Han}/u, "in the language of the device");
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "hello" }));
  lab.host.beginDrain();
  const during = await lab.send(id, { type: "prompt", message: "in between" }, "r-3");
  assert.deepEqual(during.t === "ack" && [during.status, during.restarting], ["failed", true], "the app may send it again by itself");
  await assert.rejects(lab.host.updateQueue(id, { action: "clear_all" }));
  lab.host.beginDrain(false);
  // Refused, it was not taken: the same key goes through once it can.
  await lab.settles(id, async () => assert.equal(taken(await lab.send(id, { type: "prompt", message: "in between" }, "r-3")), "started"));
  assert.deepEqual(said(lab, id), ["hello", "in between"]);
});
