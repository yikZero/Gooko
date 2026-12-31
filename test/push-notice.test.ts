// Every push event is built in one place from its conversation (src/push/notice.ts): an in-turn card is its running
// turn's, so it carries the turn's own device (F4) and its emergency (F2), as the turn's end would.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readIdentity } from "../src/gooko/identity.ts";
import { gookoHome, prepareHome } from "../src/home.ts";
import { pushEvent } from "../src/push/notice.ts";
import type { PushNotifyEvent, PushService } from "../src/push/service.ts";
import { TimeSensitiveReplies } from "../src/push/time-sensitive.ts";
import { notifyPushForInTurnAsk, notifyPushForSettled, notifyPushForStored } from "../src/push/triggers.ts";
import { normalizeAskQuestions } from "../src/shared/ask-questions.ts";
import type { TaskView } from "../src/tasks/tasks.ts";
import { parkNotification } from "../src/tasks/watch.ts";
import { TEST_MAIN, TEST_USER, testStore } from "./helpers.ts";
import { phonePush } from "./push-fixture.ts";

const ASSISTANT = `assistant_${TEST_USER}_ops`;

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "gooko-push-notice-"));
  const home = gookoHome({ GOOKO_HOME: dir });
  prepareHome(home);
  const store = testStore(join(dir, "app.sqlite"));
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: dir, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  store.upsertConversation({ id: ASSISTANT, kind: "assistant", cwd: dir, title: "Ops", userId: TEST_USER, ownerConversation: TEST_MAIN });
  const open = (conversationId: string, id: string) =>
    store.attention.open({
      id,
      conversationId,
      kind: "question",
      payload: {
        callId: id,
        questions: [{ id: `${id}:0`, callId: id, index: 0, question: "Roll back?", kind: "decision", multiSelect: false, options: [] }],
      },
    });
  const pushed: PushNotifyEvent[] = [];
  const push = {
    notify: async (event: PushNotifyEvent) => {
      pushed.push(event);
      return 1;
    },
    timeSensitiveReplies: new TimeSensitiveReplies(),
  } as unknown as PushService;
  const cleanup = () => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  };
  return { dir, home, store, open, push, pushed, cleanup };
}

const mac = { deviceId: "mac-1", platform: "macos" as const };

test("an in-turn card carries the turn's own device when its person drove the turn, and none for a background wake", () => {
  const { home, store, open, push, pushed, cleanup } = setup();
  try {
    const row = store.conversation(TEST_MAIN)!;
    const driven = { lastClient: () => mac as never, runningActors: () => [{ kind: "owner" as const }] };
    open(TEST_MAIN, "ask-1");
    notifyPushForInTurnAsk({ home, store, host: driven, push, row, callId: "ask-1" });
    assert.equal(pushed.length, 1);
    assert.equal(pushed[0]!.initiatorDeviceId, "mac-1");
    assert.equal(pushed[0]!.initiatorPlatform, "macos");
    assert.equal(pushed[0]!.subject, "ask:ask-1");

    // A turn the server woke: the device that last wrote here started nothing.
    const woken = { lastClient: () => mac as never, runningActors: () => [{ kind: "system" as const }] };
    open(TEST_MAIN, "ask-2");
    notifyPushForInTurnAsk({ home, store, host: woken, push, row, callId: "ask-2" });
    assert.equal(pushed.length, 2);
    assert.equal(pushed[1]!.initiatorDeviceId, undefined);
    assert.equal(pushed[1]!.initiatorPlatform, undefined);
  } finally {
    cleanup();
  }
});

test("a card raised in a turn marked time-sensitive is an emergency, and the parked turn does not raise it again", async () => {
  const { home, store, open, cleanup } = setup();
  const { push, alerts, events, settle, close } = phonePush(home, store);
  try {
    const row = store.conversation(ASSISTANT)!;
    push.timeSensitiveReplies.mark(ASSISTANT);
    open(ASSISTANT, "ask-1");
    notifyPushForInTurnAsk({ home, store, push, row, callId: "ask-1" });
    await settle();
    assert.equal(alerts.length, 1);
    assert.equal(events[0]!.kind, "ask_user");
    assert.equal(events[0]!.timeSensitive, "judged");
    assert.deepEqual([alerts[0]!.kind, alerts[0]!.level], ["ask_user", "time-sensitive"], "loud on the wire");
    assert.equal(push.timeSensitiveReplies.has(ASSISTANT), true, "the turn's end still takes the mark");

    notifyPushForSettled({
      home,
      store,
      host: { lastClient: () => undefined },
      push,
      row,
      run: { fromSeq: 0, actors: [] },
      manualAbort: false,
      continuing: false,
    });
    await settle();
    assert.equal(alerts.length, 1, "parked on the card its person was told of loudly");
    assert.equal(push.timeSensitiveReplies.has(ASSISTANT), false);
  } finally {
    close();
    cleanup();
  }
});

test("a turn marked after its card went out ordinary raises the emergency when it parks on that card", async () => {
  const { home, store, open, cleanup } = setup();
  const { push, alerts, events, settle, close } = phonePush(home, store);
  try {
    const row = store.conversation(ASSISTANT)!;
    open(ASSISTANT, "ask-1");
    notifyPushForInTurnAsk({ home, store, push, row, callId: "ask-1" });
    await settle();
    assert.equal(alerts.length, 1);
    assert.equal(events[0]!.timeSensitive, undefined);
    assert.equal(alerts[0]!.level, "active");

    push.timeSensitiveReplies.mark(ASSISTANT);
    notifyPushForSettled({
      home,
      store,
      host: { lastClient: () => mac as never },
      push,
      row,
      run: { fromSeq: 7, actors: [{ kind: "owner" }] },
      manualAbort: false,
      continuing: false,
    });
    await settle();
    assert.equal(alerts.length, 2, "an emergency always raises");
    assert.equal(events[1]!.kind, "ask_user");
    assert.equal(events[1]!.body, "Roll back?");
    assert.equal(events[1]!.timeSensitive, "judged");
    assert.equal(events[1]!.initiatorDeviceId, "mac-1");
    assert.equal(events[1]!.subject, "turn:7");
    assert.deepEqual([alerts[1]!.body, alerts[1]!.level], ["Roll back?", "time-sensitive"]);
  } finally {
    close();
    cleanup();
  }
});

test("the builder takes kind, sender and title from the conversation's row, and only what the caller says besides", () => {
  const { home, store, cleanup } = setup();
  try {
    const sources = { home, store };
    assert.deepEqual(pushEvent(sources, TEST_USER, ASSISTANT, { body: "Done.", kind: "reply" }), {
      userId: TEST_USER,
      conversationId: ASSISTANT,
      conversationKind: "assistant",
      senderId: "ops",
      title: "Ops",
      body: "Done.",
      kind: "reply",
      reply: {},
    });
    assert.deepEqual(pushEvent(sources, TEST_USER, TEST_MAIN, { title: "Nightly", body: "Ran.", kind: "routine", subject: "run:3", timeSensitive: "agreed" }), {
      userId: TEST_USER,
      conversationId: TEST_MAIN,
      conversationKind: "main",
      senderId: "main",
      title: "Nightly",
      body: "Ran.",
      kind: "routine",
      timeSensitive: "agreed",
      subject: "run:3",
      reply: {},
    });
    // The words are Markdown as they were written, whoever tells them.
    const written = "**Down:** ![the graph](/tmp/a.png), see [the log](https://example.com/log).";
    assert.equal(pushEvent(sources, TEST_USER, TEST_MAIN, { body: written, kind: "routine" }).body, "Down: the graph, see the log.");
    // No row: told by its id, the main conversation as the person's Gooko.
    const other = "main_u-without-row";
    const event = pushEvent(sources, "u-without-row", other, { body: "Hi.", kind: "reply" });
    assert.equal(event.conversationKind, "main");
    assert.equal(event.senderId, "main");
    assert.equal(event.title, readIdentity(home, "u-without-row").name);
    // A settled turn without its person: no device, and no mark means not loud.
    const turn = pushEvent({ ...sources, host: { lastClient: () => mac as never } }, TEST_USER, TEST_MAIN, {
      body: "Done.",
      kind: "reply",
      turn: { actors: [{ kind: "assistant" }], marked: false },
    });
    assert.equal(turn.initiatorDeviceId, undefined);
    assert.equal(turn.timeSensitive, undefined);
  } finally {
    cleanup();
  }
});

test("a turn given up because it kept losing its agent tells its person, and not with what it said on the way", () => {
  const { home, store, push, pushed, cleanup } = setup();
  try {
    const said: { id: string; [key: string]: unknown } = {
      type: "message",
      id: "a1",
      message: { role: "assistant", content: [{ type: "text", text: "All done." }] },
    };
    store.appendEntries(TEST_MAIN, [said]);
    const row = store.conversation(TEST_MAIN)!;
    const run = { fromSeq: 0, exited: true, actors: [{ kind: "owner" as const }] };
    notifyPushForSettled({ home, store, host: { lastClient: () => undefined }, push, row, run, manualAbort: false, continuing: false });
    assert.equal(pushed.length, 1);
    assert.ok(!pushed[0]!.body.includes("All done."));
  } finally {
    cleanup();
  }
});

test("a notification takes the answer to one plain question it shows, and nothing for what has to be looked at first", () => {
  const { home, store, push, pushed, cleanup } = setup();
  try {
    const row = store.conversation(TEST_MAIN)!;
    const host = { lastClient: () => undefined } as never;
    const ask = (id: string, questions: readonly object[], expiresAt?: number) => {
      const payload = { callId: id, questions: normalizeAskQuestions(id, questions) };
      store.attention.open({ id, conversationId: TEST_MAIN, kind: "question", payload, ...(expiresAt ? { expiresAt } : {}) });
      notifyPushForInTurnAsk({ home, store, push, row, callId: id });
      return pushed.at(-1)!.reply;
    };
    const branch = { question: "Which branch?", header: "Git", options: [{ label: "main" }, { label: "dev" }] };
    const plain = { question: { request: "ask-1", header: "Git", question: "Which branch?", options: ["main", "dev"] } };
    assert.deepEqual(ask("ask-1", [branch]), plain);

    const settle = (fromSeq: number) =>
      notifyPushForSettled({ home, store, host, push, row, run: { fromSeq, actors: [] }, manualAbort: false, continuing: false });
    settle(0);
    assert.deepEqual(pushed.at(-1)!.reply, plain, "the turn's end says the question too");
    const message = { role: "assistant", content: [{ type: "text", text: "Both branches build." }], stopReason: "stop" };
    store.appendEntries(TEST_MAIN, [{ id: "e-1", type: "message", message } as { id: string }]);
    settle(0);
    assert.equal(pushed.at(-1)!.body, "Both branches build.");
    assert.equal(pushed.at(-1)!.reply, undefined, "a choice beside words that do not ask it");

    assert.equal(ask("ask-2", [branch, { ...branch, question: "And the tag?" }]), undefined, "more questions than it shows");
    assert.equal(ask("ask-3", [{ ...branch, multi_select: true }]), undefined);
    assert.equal(ask("ask-4", [{ question: "Delete the branch?", kind: "approval" }]), undefined);
    assert.equal(ask("ask-5", [{ question: "Send this mail?", options: [{ label: "Send" }, { label: "Don’t send" }] }], Date.now() + 60_000), undefined);

    store.attention.resolve("ask-5", "cancelled", "test");
    settle(0);
    assert.deepEqual(pushed.at(-1)!.reply, {}, "a reply is answered with a message");
  } finally {
    cleanup();
  }
});

test("a task whose time came takes a message, but none beside an open approval, which the message would put away", () => {
  const { home, store, cleanup } = setup();
  try {
    const back = (status: object) => parkNotification(home, store, { id: ASSISTANT, userId: TEST_USER, title: "Clean up", status } as unknown as TaskView);
    assert.deepEqual(back({ attention: "blocked", reason: "question", line: "Which one?" }).reply, {});
    const payload = { callId: "ask-1", questions: normalizeAskQuestions("ask-1", [{ question: "Delete the branch?", kind: "approval" }]) };
    store.attention.open({ id: "ask-1", conversationId: ASSISTANT, kind: "question", payload });
    assert.equal(back({ attention: "blocked", reason: "question", line: "Delete the branch?" }).reply, undefined);
    assert.equal(back({ attention: "yours", reason: "todo" }).reply, undefined);
  } finally {
    cleanup();
  }
});

test("an iPhone shows a question with its choices and answers its card; an approval, or a question too long to show whole, only opens", async () => {
  const { home, store, cleanup } = setup();
  const { push, alerts, settle, close } = phonePush(home, store);
  try {
    const row = store.conversation(ASSISTANT)!;
    const ask = async (id: string, question: object) => {
      store.attention.open({ id, conversationId: ASSISTANT, kind: "question", payload: { callId: id, questions: normalizeAskQuestions(id, [question]) } });
      notifyPushForInTurnAsk({ home, store, push, row, callId: id });
      await settle();
    };
    await ask("ask-1", { question: "Which branch?", options: [{ label: "main" }, { label: "dev", recommended: true }] });
    await ask("ask-2", { question: "Delete the branch?", kind: "approval" });
    // The end of a turn tells of the question cut short, with its header: what can be answered is said whole all the same.
    const asked = `${"Which of these two branches goes out ".repeat(5)}today?`;
    const payload = {
      callId: "ask-4",
      questions: normalizeAskQuestions("ask-4", [{ question: asked, header: "Git", options: [{ label: "main" }, { label: "dev" }] }]),
    };
    store.attention.open({ id: "ask-4", conversationId: TEST_MAIN, kind: "question", payload });
    const host = { lastClient: () => undefined } as never;
    const main = store.conversation(TEST_MAIN)!;
    notifyPushForSettled({ home, store, host, push, row: main, run: { fromSeq: 0, actors: [] }, manualAbort: false, continuing: false });
    await settle();
    assert.equal(alerts.pop()!.body, `${asked}\n1. main\n2. dev`);
    const long = "先看一下这几个方案".repeat(30);
    await ask("ask-3", { question: long, options: [1, 2, 3, 4].map((n) => ({ label: `${n}${"长".repeat(100)}` })) });
    assert.deepEqual(
      alerts.slice(0, 2).map(({ body, takesMessage, answers }) => [body, takesMessage, answers]),
      [
        ["Which branch?\n1. main\n2. dev (recommended)", true, "ask-1"],
        ["Delete the branch?", false, undefined],
      ],
    );
    const cut = alerts[2]!;
    assert.deepEqual([cut.takesMessage, cut.answers, cut.body.includes("1.")], [false, undefined, false], "never some of its choices");
    assert.ok(long.startsWith(cut.body.replace("…", "")), cut.body);
  } finally {
    close();
    cleanup();
  }
});

test("a card closed elsewhere leaves the iPhone, and is not told of late; a reply nobody has seen stays", async () => {
  const { home, store, cleanup } = setup();
  const { push, alerts, clears, state, userId, settle, close } = phonePush(home, store, { silentSyncDebounceMs: 0 });
  try {
    const row = store.conversation(ASSISTANT)!;
    const ask = async (id: string) => {
      const payload = { callId: id, questions: normalizeAskQuestions(id, [{ question: `${id}?`, options: [{ label: "a" }, { label: "b" }] }]) };
      store.attention.open({ id, conversationId: ASSISTANT, kind: "question", payload });
      notifyPushForInTurnAsk({ home, store, push, row, callId: id });
      await settle();
    };
    await ask("ask-1");
    store.attention.resolve("ask-1", "cancelled", "stop");
    await settle();
    assert.equal(alerts.length, 1);
    assert.deepEqual(clears, [[ASSISTANT]]);

    // Held for a Mac in use, and closed before the person leaves it.
    const desk = { deviceId: "mac-1", platform: "macos", state: "present", conversationId: null, canNotify: true } as const;
    state.devices = [desk];
    await ask("ask-2");
    store.attention.resolve("ask-2", "cancelled", "stop");
    state.devices = [];
    push.onPresenceChanged(userId);
    await settle();
    assert.equal(alerts.length, 1);

    await push.notify(pushEvent({ home, store }, TEST_USER, ASSISTANT, { body: "Deployed.", kind: "reply", subject: "turn:9" }));
    await ask("ask-3");
    store.attention.resolve("ask-3", "cancelled", "stop");
    await settle();
    assert.equal(alerts.length, 3);
    assert.equal(clears.length, 1, "the reply is still to be read");
  } finally {
    close();
    cleanup();
  }
});

test("a routine's result is told under the routine's name, not the assistant's whose chat it is in", () => {
  const { home, store, push, pushed, cleanup } = setup();
  try {
    store.upsertSchedule({
      ...{ id: "brief", userId: TEST_USER, name: "Morning brief", description: "", enabled: true, kind: "cron", cron: "0 9 * * *" },
      ...{ timezone: "UTC", prompt: "Write it", delivery: "conversation", timeoutMinutes: 10, nextRunAt: null },
    });
    const runId = store.insertScheduleRun("brief", 1);
    store.finishScheduleRun(runId, { finishedAt: 2, status: "ok", summary: "Three mails to answer." });
    notifyPushForStored({ home, store, push, row: store.conversation(ASSISTANT)!, runs: [runId] });
    assert.deepEqual([pushed[0]?.title, pushed[0]?.body], ["Morning brief", "Three mails to answer."]);
  } finally {
    cleanup();
  }
});
