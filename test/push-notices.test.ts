// A push is a standing notice (docs/plans/2026-12-20-push-notices.md): what a person has not seen stays until they have,
// so a phone that could not be told now is told later (F3), a restart forgets nothing (I5), a card is told once (D6), and
// a card held for a desktop reaches the phone once the desktop is left even though only a turn's end flags unread (F8).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gookoHome, prepareHome } from "../src/home.ts";
import { inboxEvent } from "../src/push/inbox.ts";
import type { ClientPresenceSnapshot, PushNotifyEvent } from "../src/push/service.ts";
import { INBOX_ID } from "../src/shared/conversation-ids.ts";
import { TEST_MAIN, TEST_USER, testStore } from "./helpers.ts";
import { type PhonePushOptions, phonePush } from "./push-fixture.ts";

const OTHER = `assistant_${TEST_USER}_ops`;

function setup(options: PhonePushOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), "gooko-push-notices-"));
  const home = gookoHome({ GOOKO_HOME: dir });
  prepareHome(home);
  const store = testStore(join(dir, "app.sqlite"));
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: dir, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  store.upsertConversation({ id: OTHER, kind: "assistant", cwd: dir, title: "Ops", userId: TEST_USER, ownerConversation: TEST_MAIN });
  const fixture = phonePush(home, store, { silentSyncDebounceMs: 5, ...options });
  const event = (conversationId: string, extra: Partial<PushNotifyEvent> = {}): PushNotifyEvent => ({
    userId: TEST_USER,
    conversationId,
    conversationKind: conversationId === TEST_MAIN ? "main" : "assistant",
    senderId: conversationId === TEST_MAIN ? "main" : "ops",
    title: "Gooko",
    body: "Done",
    kind: "reply",
    ...extra,
  });
  const read = (conversationId: string, reader?: string) => {
    store.setUnread(conversationId, false);
    fixture.push.onConversationRead(TEST_USER, conversationId, reader);
  };
  // The service's own timers are unref'd, as a server's are: this keeps the test's process up while they run.
  const keepAlive = setInterval(() => undefined, 1_000);
  const cleanup = () => {
    clearInterval(keepAlive);
    fixture.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  };
  return { ...fixture, store, event, read, fixture, cleanup };
}

const mac = (state: "focused" | "present" | "away", conversationId: string | null = null): ClientPresenceSnapshot => ({
  deviceId: "mac",
  platform: "macos",
  state,
  conversationId,
  canNotify: true,
});

test("a push that meets the phone in backoff reaches it once the backoff is over, unless it was read meanwhile", async () => {
  const s = setup();
  try {
    s.store.setUnread(TEST_MAIN, true);
    s.store.setUnread(OTHER, true);
    // APNs is down: the request is tried three times, then the phone is in backoff for a second (it asked for less).
    s.state.result = { ok: false, permanent: false, status: 503, reason: "ServiceUnavailable", retryAfterMs: 100 };
    assert.equal(await s.fixture.push.notify(s.event(TEST_MAIN, { body: "Deployed" })), 0);
    assert.equal(s.state.attempts, 3);
    const backoffUntil = s.store.push.get(s.phoneId)?.backoffUntil;
    assert.ok(backoffUntil && backoffUntil > Date.now());
    // Raised during the backoff: not tried now.
    assert.equal(await s.fixture.push.notify(s.event(OTHER, { body: "Checked" })), 0);
    assert.equal(s.state.attempts, 3);
    s.state.result = { ok: true, apnsId: "ok" };
    await s.settle(500);
    assert.equal(s.alerts.length, 0, "still in backoff");
    await s.settle(800);
    assert.deepEqual(s.alerts.map((a) => a.body).sort(), ["Checked", "Deployed"]);
  } finally {
    s.cleanup();
  }

  const r = setup();
  try {
    r.store.setUnread(TEST_MAIN, true);
    r.state.result = { ok: false, permanent: false, status: 503, reason: "ServiceUnavailable", retryAfterMs: 100 };
    await r.fixture.push.notify(r.event(TEST_MAIN));
    r.state.result = { ok: true, apnsId: "ok" };
    r.read(TEST_MAIN, "mac");
    await r.settle(1_300);
    assert.deepEqual(r.alerts, [], "read during the backoff: nothing to tell");
  } finally {
    r.cleanup();
  }
});

test("a push over the burst limit reaches the phone once the minute is over, unless it was read meanwhile", async () => {
  let clock = new Date("2026-12-20T10:00:00Z").getTime();
  const s = setup({ now: () => clock });
  try {
    s.store.setUnread(TEST_MAIN, true);
    s.store.setUnread(OTHER, true);
    for (let i = 0; i < 12; i += 1) assert.equal(await s.fixture.push.notify(s.event(TEST_MAIN, { body: `Step ${i}` })), 1);
    assert.equal(await s.fixture.push.notify(s.event(OTHER, { body: "Thirteenth" })), 0, "over the limit");
    assert.equal(s.alerts.length, 12);
    clock += 61_000;
    s.fixture.push.onPresenceChanged(TEST_USER);
    await s.settle();
    assert.equal(s.alerts.at(-1)?.body, "Thirteenth");
    assert.equal(s.alerts.length, 13);

    // Over the limit again, and read before the minute is over: never sent.
    for (let i = 0; i < 11; i += 1) await s.fixture.push.notify(s.event(TEST_MAIN, { body: `Again ${i}` }));
    assert.equal(s.alerts.length, 24);
    assert.equal(await s.fixture.push.notify(s.event(OTHER, { body: "Read in time" })), 0);
    s.read(OTHER, "mac");
    clock += 61_000;
    s.fixture.push.onPresenceChanged(TEST_USER);
    await s.settle();
    assert.equal(s.alerts.length, 24);
  } finally {
    s.cleanup();
  }
});

test("after a restart a read still clears the phone, a held notice is still held, and the grace comes first", async () => {
  let clock = new Date("2026-12-20T10:00:00Z").getTime();
  const s = setup({ now: () => clock, restartGraceMs: 60 });
  try {
    s.store.setUnread(TEST_MAIN, true);
    s.store.setUnread(OTHER, true);
    // Told to the phone, then the server restarts: reading it on the Mac still takes it off the phone.
    assert.equal(await s.fixture.push.notify(s.event(TEST_MAIN)), 1);
    // Held for the Mac in use.
    s.state.devices = [mac("present")];
    assert.equal(await s.fixture.push.notify(s.event(OTHER, { body: "Held" })), 0);
    s.fixture.restart();
    s.read(TEST_MAIN, "mac");
    await s.settle();
    assert.deepEqual(s.clears, [[TEST_MAIN]]);

    // The Mac has not reconnected yet: inside the grace the phone is not told, even on a presence change.
    s.state.devices = [];
    s.fixture.push.onPresenceChanged(TEST_USER);
    await s.settle();
    assert.equal(s.alerts.length, 1);
    // The grace is over and no desktop came back: the held notice goes to the phone.
    clock += 61;
    await s.settle(100);
    assert.deepEqual(
      s.alerts.map((a) => a.body),
      ["Done", "Held"],
    );
  } finally {
    s.cleanup();
  }
});

test("a person is told of a thing once: the same subject, the cards a turn parked on, unless an emergency none carried", async () => {
  const s = setup();
  try {
    const card = s.event(TEST_MAIN, { kind: "ask_user", body: "Roll back?", subject: "ask:a" });
    assert.equal(await s.fixture.push.notify(card), 1);
    assert.equal(await s.fixture.push.notify(card), 0, "the same subject");
    assert.equal(await s.fixture.push.notify(s.event(TEST_MAIN, { kind: "ask_user", body: "Roll back?", subject: "ask:b" })), 1);
    const parked = s.event(TEST_MAIN, { kind: "ask_user", body: "Roll back?", subject: "turn:4", covers: ["ask:a", "ask:b"] });
    assert.equal(await s.fixture.push.notify(parked), 0, "parked on cards all told");
    assert.equal(await s.fixture.push.notify({ ...parked, timeSensitive: "judged" }), 1, "an emergency none of them carried");
    assert.deepEqual(
      s.alerts.map((a) => a.level),
      ["active", "active", "time-sensitive"],
    );
    assert.equal(await s.fixture.push.notify({ ...parked, subject: "turn:5", timeSensitive: "judged" }), 0, "that emergency is told");
    // Seen: the notice goes, and what it told is still nothing new; another card is.
    s.read(TEST_MAIN, s.phoneId);
    assert.equal(s.store.push.listNotices().length, 0);
    assert.equal(await s.fixture.push.notify(card), 0);
    assert.equal(await s.fixture.push.notify({ ...parked, subject: "turn:6" }), 0, "parked on cards its person has seen");
    assert.equal(await s.fixture.push.notify(s.event(TEST_MAIN, { kind: "ask_user", body: "Deploy?", subject: "ask:c" })), 1);
  } finally {
    s.cleanup();
  }
});

test("a phone that has the latest revision is not held nor waited for again, nor logged as such", async () => {
  const lines: string[] = [];
  const s = setup({ log: (line) => lines.push(line) });
  try {
    s.state.devices = [mac("away")];
    assert.equal(await s.fixture.push.notify(s.event(TEST_MAIN, { subject: "turn:1" })), 1);
    // The person comes back to the Mac, and then looks at the conversation on the iPhone: the phone has it already.
    s.state.devices = [mac("present")];
    s.fixture.push.onPresenceChanged(TEST_USER);
    s.state.devices = [mac("present"), { deviceId: s.phoneId, platform: "ios", state: "focused", conversationId: TEST_MAIN, canNotify: true }];
    s.fixture.push.onPresenceChanged(TEST_USER);
    await s.settle();
    assert.equal(s.alerts.length, 1);
    assert.deepEqual(
      lines.map((line) => line.replace(/^\S+ /, "").replace(/; devices: .*/, "")),
      [`push ${TEST_MAIN} reply: phone now: sent 1`],
    );
  } finally {
    s.cleanup();
  }
});

test("a card held for a desktop, in a conversation no turn's end has flagged unread, reaches the phone once the desktop is left, and goes once seen", async () => {
  const s = setup();
  try {
    // An in-turn card: its turn is still running, so the conversation is not flagged unread.
    assert.equal(s.store.conversation(TEST_MAIN)?.unread, false);
    s.state.devices = [mac("present")];
    const card = s.event(TEST_MAIN, { kind: "ask_user", body: "Which branch?", subject: "ask:a" });
    assert.equal(await s.fixture.push.notify(card), 0);
    // The person leaves the Mac without opening it: the phone has it.
    s.state.devices = [mac("away")];
    s.fixture.push.onPresenceChanged(TEST_USER);
    await s.settle();
    assert.deepEqual(
      s.alerts.map((a) => a.body),
      ["Which branch?"],
    );
    // They open the conversation on the Mac: seen, so the phone's notification is withdrawn.
    s.state.devices = [mac("focused", TEST_MAIN)];
    s.fixture.push.onPresenceChanged(TEST_USER);
    await s.settle();
    assert.deepEqual(s.clears, [[TEST_MAIN]]);
    s.state.devices = [mac("away")];
    s.fixture.push.onPresenceChanged(TEST_USER);
    await s.settle();
    assert.equal(s.alerts.length, 1, "seen, nothing left to tell");
  } finally {
    s.cleanup();
  }
});

test("what piled up while the Mac was in use rings once on the phone, for the question; each is still its own notification", async () => {
  const s = setup();
  try {
    const ids = ["task-1", "task-2", "task-3"];
    for (const id of ids) s.store.upsertConversation({ id, kind: "session", cwd: "/", title: id, userId: TEST_USER, ownerConversation: TEST_MAIN });
    for (const id of [...ids, TEST_MAIN, OTHER]) s.store.setUnread(id, true);
    s.state.devices = [mac("present")];
    await s.fixture.push.notify(s.event("task-1"));
    await s.fixture.push.notify(s.event("task-2", { kind: "ask_user", body: "Which one?" }));
    await s.fixture.push.notify(s.event("task-3"));
    await s.fixture.push.notify(s.event(TEST_MAIN));
    assert.equal(s.alerts.length, 0, "held for the Mac");

    s.state.devices = [mac("away")];
    s.fixture.push.onPresenceChanged(TEST_USER);
    await s.settle();
    assert.deepEqual(s.alerts.map((a) => a.conversationId).sort(), [...ids, TEST_MAIN].sort());
    assert.deepEqual(
      s.alerts.filter((a) => a.level !== "passive").map((a) => [a.conversationId, a.level]),
      [["task-2", "active"]],
    );
    // Something new later rings again, and an emergency is never the quiet one.
    await s.fixture.push.notify(s.event(OTHER));
    assert.equal(s.alerts.at(-1)?.level, "active");
    s.state.devices = [mac("present")];
    await s.fixture.push.notify(s.event("task-2", { kind: "ask_user", body: "And now?" }));
    s.state.devices = [];
    await s.fixture.push.notify(s.event(TEST_MAIN, { timeSensitive: "agreed" }));
    await s.settle();
    assert.deepEqual(
      s.alerts.slice(-2).map((a) => [a.conversationId, a.level]),
      [
        [TEST_MAIN, "time-sensitive"],
        ["task-2", "passive"],
      ],
    );
  } finally {
    s.cleanup();
  }
});

test("tasks that come back together are one notification, which names only those still to be looked at and goes with the last", async () => {
  const s = setup();
  try {
    const waiting = new Set(["task-1", "task-2", "task-3", "task-4"]);
    s.fixture.push.taskWaits((id) => waiting.has(id));
    for (const id of waiting) s.store.upsertConversation({ id, kind: "session", cwd: "/", title: id, userId: TEST_USER, ownerConversation: TEST_MAIN });
    const due = [...waiting].map((id) => s.event(id, { title: `Title ${id}`, body: `Time’s up: ${id}` }));
    s.state.devices = [mac("present")];
    await s.fixture.push.notify(inboxEvent(TEST_USER, due, "en"));
    // Read on the Mac before it is left: the phone never hears of that one.
    s.read("task-1", "mac");
    s.state.devices = [mac("away")];
    s.fixture.push.onPresenceChanged(TEST_USER);
    await s.settle();
    const shown = () => s.alerts.map((a) => [a.conversationId, a.title, a.body, a.level]);
    const three = [INBOX_ID, "3 tasks: time’s up", "Title task-2, Title task-3, Title task-4", "active"];
    assert.deepEqual(shown(), [three]);

    // Finished on the Mac, then one that asks something of its own: the phone's notification is corrected in silence.
    waiting.delete("task-2");
    s.fixture.push.onTasksChanged(TEST_USER);
    await s.settle();
    const two = [INBOX_ID, "2 tasks: time’s up", "Title task-3, Title task-4", "passive"];
    assert.deepEqual(shown(), [three, two]);
    await s.fixture.push.notify(s.event("task-3", { kind: "ask_user", body: "Which one?" }));
    await s.settle();
    assert.deepEqual(shown().slice(2).sort(), [
      [INBOX_ID, "Title task-4", "Time’s up: task-4", "passive"],
      ["task-3", "Gooko", "Which one?", "active"],
    ]);
    assert.deepEqual(s.clears, []);
    s.read("task-4", "mac");
    await s.settle();
    assert.deepEqual(s.clears, [[INBOX_ID]]);
    assert.equal(s.alerts.length, 4);
  } finally {
    s.cleanup();
  }
});

test("the inbox on screen is where tasks that came back together are seen", async () => {
  const s = setup();
  try {
    for (const id of ["task-1", "task-2"])
      s.store.upsertConversation({ id, kind: "session", cwd: "/", title: id, userId: TEST_USER, ownerConversation: TEST_MAIN });
    s.state.devices = [mac("present")];
    await s.fixture.push.notify(inboxEvent(TEST_USER, [s.event("task-1"), s.event("task-2")], "en"));
    s.state.devices = [mac("focused", INBOX_ID)];
    s.fixture.push.onPresenceChanged(TEST_USER);
    s.state.devices = [];
    s.fixture.push.onPresenceChanged(TEST_USER);
    await s.settle();
    assert.deepEqual(s.alerts, []);
  } finally {
    s.cleanup();
  }
});
