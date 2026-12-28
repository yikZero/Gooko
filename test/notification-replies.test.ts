// What the person wrote or chose on a Mac notification (apps/desktop/electron/notification-replies.ts): it reaches the
// server once, and what does not is never gone without a word.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createNotificationReplies, type UnsentReply } from "../apps/desktop/electron/notification-replies.ts";
import { loadWindowState, saveWindowState } from "../apps/desktop/electron/window-state.ts";
import type { ClientMessage } from "../src/protocol.ts";

function setup({ online = true, locked = false, giveUpMs = 60_000 } = {}) {
  const state = { online, locked, paired: true, kept: [] as readonly UnsentReply[] };
  const sent: ClientMessage[] = [];
  const notSent: unknown[] = [];
  const replies = createNotificationReplies({
    connection: () => ({ send: (message) => state.online && sent.push(message) > 0, reconnectNow() {} }),
    paired: () => state.paired,
    someoneHere: () => !state.locked,
    windowState: {
      get: () => ({ unsentReplies: state.kept }),
      remember: ({ unsentReplies }) => {
        state.kept = unsentReplies;
      },
      flush() {},
    },
    onNotSent: ({ conversationId, text }, reason) => notSent.push([conversationId, text, reason]),
    giveUpMs,
  });
  const commands = () => sent.filter((message) => message.t === "command");
  /** As the window does: it puts them in the input boxes, and says so. */
  const takeUnsent = () => {
    const unsent = replies.unsent();
    replies.placed(unsent.map(({ key }) => key));
    return unsent;
  };
  return { state, sent, notSent, replies: { ...replies, takeUnsent }, commands };
}
const question = { request: "ask-1", header: "Git", question: "Which branch?", options: ["main", "dev"] };

test("a message is sent after the read of what it replies to, an answer to its card", () => {
  const { state, sent, commands, replies } = setup();
  replies.deliver({ conversationId: "main_u1", text: " Go on \n" });
  assert.deepEqual(
    sent.map((message) => (message.t === "request" ? message.method : message.t)),
    ["conversations.markRead", "command"],
  );
  replies.deliver({ conversationId: "s1", text: "dev", question, chosen: true });
  assert.deepEqual(
    commands().map(({ conversation, command }) => [conversation, command]),
    [
      ["main_u1", { type: "prompt", message: "Go on" }],
      ["s1", { type: "answer", request: "ask-1", answers: [{ header: "Git", question: "Which branch?", answer: "dev" }] }],
    ],
  );
  // Until the server has it a crash must not lose it, and the window must not take it for unsent.
  assert.deepEqual([state.kept.map(({ text }) => text), replies.takeUnsent()], [["Go on"], []]);
  replies.acked({ t: "ack", key: commands()[0]!.key, status: "accepted" });
  assert.deepEqual(state.kept, []);
});

test("a lost connection or a restarting server gets it again under the same key", () => {
  const { state, commands, notSent, replies } = setup({ online: false });
  replies.deliver({ conversationId: "main_u1", text: "Go on" });
  state.online = true;
  replies.connected(true);
  replies.connected(false);
  replies.connected(true);
  const { key } = commands()[0]!;
  replies.acked({ t: "ack", key, status: "failed", error: "Restarting", restarting: true });
  replies.connected(true);
  replies.acked({ t: "ack", key, status: "duplicate" });
  replies.connected(true);
  assert.deepEqual(
    commands().map((command) => command.key),
    [key, key, key],
  );
  assert.deepEqual([notSent, state.kept], [[], []]);
});

test("what does not get through goes to the input box and its person is told: refused, no connection in time, a locked Mac", async () => {
  const refused = setup();
  refused.replies.deliver({ conversationId: "s1", text: "release", question });
  refused.replies.acked({ t: "ack", key: refused.commands()[0]!.key, status: "failed", error: "Already answered" });
  assert.deepEqual(refused.notSent, [["s1", "release", "Already answered"]]);
  assert.deepEqual(
    refused.replies.takeUnsent().map(({ conversationId, text }) => [conversationId, text]),
    [["s1", "release"]],
  );
  assert.deepEqual(refused.replies.takeUnsent(), [], "the window has it");

  const away = setup({ online: false, giveUpMs: 5 });
  away.replies.deliver({ conversationId: "main_u1", text: "Go on" });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual([away.notSent.length, away.replies.takeUnsent().length], [1, 1]);
  away.state.online = true;
  away.replies.connected(true);
  assert.deepEqual(away.sent, [], "it is its person's to send now");

  const locked = setup({ locked: true });
  locked.replies.deliver({ conversationId: "main_u1", text: "Delete it all" });
  assert.deepEqual([locked.sent, locked.notSent.length, locked.replies.takeUnsent().length], [[], 1, 1]);
});

test("a choice that was refused is not put in the input box: its card is where it is made", () => {
  const { commands, notSent, replies } = setup();
  replies.deliver({ conversationId: "s1", text: "dev", question, chosen: true });
  replies.acked({ t: "ack", key: commands()[0]!.key, status: "failed", error: "Already answered" });
  assert.deepEqual([notSent, replies.takeUnsent()], [[["s1", "dev", "Already answered"]], []]);
});

test("a reply still on its way when the app ends is there at the next start; none goes to the next person paired", () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-replies-"));
  try {
    const file = join(dir, "window-state.json");
    const before = setup({ online: false });
    before.replies.deliver({ conversationId: "main_u1", text: "Go on" });
    saveWindowState(file, { unsentReplies: before.state.kept });
    before.replies.forget();
    assert.deepEqual(before.state.kept, []);
    before.state.online = true;
    before.replies.connected(true);
    assert.deepEqual(before.sent, []);

    const after = setup();
    after.state.kept = loadWindowState(file).unsentReplies ?? [];
    assert.equal(after.replies.takeUnsent()[0]?.text, "Go on");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("what was sent is asked about under its key, not called unsent: the answer was lost with the connection, or the app ended", async () => {
  const { state, commands, notSent, replies } = setup({ giveUpMs: 5 });
  replies.deliver({ conversationId: "main_u1", text: "Go on" });
  replies.deliver({ conversationId: "s1", text: "release", question });
  state.online = false;
  replies.connected(false);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual([notSent, replies.takeUnsent()], [[], []], "the server may have both");

  const dir = mkdtempSync(join(tmpdir(), "gooko-replies-"));
  try {
    const file = join(dir, "window-state.json");
    saveWindowState(file, { unsentReplies: state.kept });
    const next = setup();
    next.state.kept = loadWindowState(file).unsentReplies ?? [];
    assert.deepEqual(next.replies.takeUnsent(), []);
    next.replies.connected(true);
    const sent = commands().map(({ key, command }) => ({ key, command }));
    assert.deepEqual(
      next.commands().map(({ key, command }) => ({ key, command })),
      sent,
    );
    assert.equal(next.sent.length, 2, "what came since was not read");
    next.replies.acked({ t: "ack", key: sent[0]!.key, status: "duplicate" });
    next.replies.acked({ t: "ack", key: sent[1]!.key, status: "failed", error: "Already answered" });
    assert.deepEqual(next.notSent, [["s1", "release", "Already answered"]]);
    assert.deepEqual(
      next.replies.takeUnsent().map(({ text }) => text),
      ["release"],
    );
    assert.deepEqual(next.state.kept, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("what is written while this Mac has no server never goes to the one it is paired with next", () => {
  const { state, sent, notSent, replies } = setup({ online: false });
  state.paired = false;
  replies.deliver({ conversationId: "main_u1", text: "Go on" });
  Object.assign(state, { paired: true, online: true });
  replies.connected(true);
  assert.deepEqual([sent, state.kept, notSent], [[], [], [["main_u1", "Go on", undefined]]]);
});

test("a reply stays kept until the window says that it is in the input box", () => {
  const { commands, replies } = setup();
  replies.deliver({ conversationId: "s1", text: "Go on" });
  const { key } = commands()[0]!;
  replies.placed([key]);
  replies.acked({ t: "ack", key, status: "failed", error: "Busy" });
  assert.equal(replies.unsent().length, 1, "a window cannot let go of one still on its way");
  assert.equal(replies.unsent().length, 1);
  replies.placed([key]);
  assert.deepEqual(replies.unsent(), []);
});
