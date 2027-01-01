// A message sent from the desktop's composer until the server has it (apps/desktop/src/messageSends.ts): where its words
// are when the connection goes before the answer came.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Commands } from "../apps/desktop/src/commands.ts";
import { createDraftStore, type StorageLike } from "../apps/desktop/src/drafts.ts";
import { MessageSends, type OutgoingMessage } from "../apps/desktop/src/messageSends.ts";
import type { ClientMessage, Command } from "../src/protocol.ts";

Object.assign(globalThis, { localStorage: { getItem: () => "en" } });

const MINUTE = 60_000;
const settled = () => new Promise<void>((resolve) => setImmediate(resolve));

function disk(): StorageLike {
  const data = new Map<string, string>();
  return { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => void data.set(key, value), removeItem: (key) => void data.delete(key) };
}

/** A server that takes each key once, over a line that drops what a test says it drops. */
function server() {
  const taken: { key: string; text: string }[] = [];
  const sent: string[] = [];
  const line = { up: true, arrives: true, answers: true, refuses: "" };
  return { taken, sent, line };
}

/** The window: its client, composer draft and outbox. Another one on the same disk is the app opened anew. */
function open(host: ReturnType<typeof server>, storage = disk()) {
  const { line, taken, sent } = host;
  const drafts = createDraftStore({ storage, debounceMs: 0, cloudDebounceMs: 0, attachWindowListeners: false });
  const sends = new MessageSends(drafts, storage);
  const commands: Commands = new Commands(
    async (message: ClientMessage) => {
      if (!line.up || message.t !== "command") return false;
      const { key, command } = message;
      sent.push(key);
      if (!line.arrives) return true;
      const again = taken.some((one) => one.key === key);
      if (!again && !line.refuses) taken.push({ key, text: (command as { message: string }).message });
      if (line.answers) {
        queueMicrotask(() =>
          commands.ack(line.refuses ? { t: "ack", key, status: "failed", error: line.refuses } : { t: "ack", key, status: again ? "duplicate" : "accepted" }),
        );
      }
      return true;
    },
    async (_conversation, key) => ({ received: taken.some((one) => one.key === key) }),
  );
  const listeners = new Set<() => void>();
  const client = {
    status: line.up ? "connected" : "offline",
    onChange: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    command: (conversation: string, command: Command, key = "", sentAt?: number) => commands.send(conversation, command, key, sentAt),
    uploadLimits: { maxFiles: 10 },
  };
  const connection = (up: boolean) => {
    line.up = up;
    client.status = up ? "connected" : "offline";
    if (up) commands.connected();
    else commands.disconnected(false);
    for (const listener of listeners) listener();
  };
  if (line.up) commands.connected();
  const start = () => sends.start(client as never);
  return {
    drafts,
    sends,
    start,
    connection,
    storage,
    /** What the composer does. */
    write(text: string, more: Partial<OutgoingMessage> = {}) {
      const result = sends.send(client as never, { conversation: "c", how: "prompt", mode: "prompt", text, written: true, ...more });
      drafts.clearSubmitted("c", new Set());
      return result;
    },
    drawn: () => sends.sending().map(({ text }) => text),
  };
}

for (const arrives of [true, false]) {
  test(`${arrives ? "delivered but not answered" : "lost on its way"} as the connection goes: there once after it is back, and only what was typed since in the composer`, async () => {
    const host = server();
    const app = open(host);
    app.start();
    Object.assign(host.line, { arrives, answers: false });
    const sent = [app.write("The first"), app.write("The second")];
    app.connection(false);
    await settled();
    assert.equal(app.drafts.getText("c"), "");
    assert.equal(app.sends.notSent("c"), undefined);
    assert.deepEqual(app.drawn(), ["The first", "The second"]);
    app.drafts.setText("c", "typed since");

    Object.assign(host.line, { arrives: true, answers: true });
    app.connection(true);
    assert.deepEqual(await Promise.all(sent), [true, true]);
    assert.deepEqual(
      host.taken.map(({ text }) => text),
      ["The first", "The second"],
    );
    assert.equal(app.drafts.getText("c"), "typed since");
    assert.equal(app.sends.notSent("c"), undefined);
    assert.deepEqual(app.drawn(), []);
  });
}

test("never connected again: the words are back before what was typed since, and the same again goes under its key", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000_000 });
  const host = server();
  const app = open(host);
  app.start();
  host.line.answers = false;
  const sent = [app.write("The first"), app.write("The second")];
  app.connection(false);
  app.drafts.setText("c", "since");
  t.mock.timers.tick(5 * MINUTE);
  assert.deepEqual(await Promise.all(sent), [false, false]);
  assert.equal(app.drafts.getText("c"), "The first\n\nThe second\n\nsince");
  assert.equal(app.sends.notSent("c")?.status, "unknown");
  assert.deepEqual(app.drawn(), []);

  // It had arrived: the conversation shows it, and there is no doubt to speak of any more.
  app.connection(true);
  app.sends.stored("c", (key) => key === host.taken[0]?.key);
  assert.equal(app.sends.notSent("c"), undefined);
  host.line.answers = true;
  assert.equal(await app.write("The first"), true);
  assert.equal(host.taken.length, 2);
});

test("the app quits before the answer: opened anew it sends the message again, and shows it meanwhile", async () => {
  const host = server();
  const before = open(host);
  before.start();
  before.drafts.setText("c", "The first");
  Object.assign(host.line, { answers: false });
  void before.write("The first");
  before.connection(false);

  const app = open(host, before.storage);
  app.start();
  await settled();
  assert.equal(app.drafts.getText("c"), "");
  assert.deepEqual(app.drawn(), ["The first"]);
  host.line.answers = true;
  app.connection(true);
  await settled();
  assert.deepEqual(app.drawn(), []);
  assert.equal(host.taken.length, 1);
  assert.equal(new Set(host.sent).size, 1);

  const later = open(host, before.storage);
  later.start();
  await settled();
  assert.equal(host.sent.length, 2, "nothing is left to send");
});

test("refused, it is back with its files and its quote, and the reason is said", async () => {
  const host = server();
  const app = open(host);
  app.start();
  host.line.refuses = "No model";
  const file = { id: "1".repeat(64), name: "shot.png", size: 12, mediaType: "image/png" };
  const quote = { text: "It failed.", seq: 3 };
  assert.equal(await app.write("why?", { files: [file], quote }), false);
  assert.equal(app.drafts.getText("c"), "why?");
  assert.deepEqual(app.drafts.getQuote("c"), quote);
  assert.deepEqual(
    app.drafts.getAttachments("c").map((item) => item.uploaded),
    [file],
  );
  assert.deepEqual(app.sends.notSent("c"), { status: "failed", error: "No model" });
});

test("tried without a connection it says so until there is one; a quick reply does not land in the composer", async () => {
  const host = server();
  const app = open(host);
  app.start();
  app.connection(false);
  assert.equal(await app.write("Yes", { written: undefined, next: "call_1" }), false);
  assert.equal(app.drafts.getText("c"), "");
  assert.equal(app.sends.notSent("c")?.unsent, true);
  app.connection(true);
  assert.equal(app.sends.notSent("c"), undefined);
});

test("started twice, as React does in development, a command on its way is not sent again or put back", async () => {
  const host = server();
  const app = open(host);
  const stop = app.start();
  host.line.answers = false;
  void app.write("/compact");
  stop();
  app.start();
  await settled();
  assert.equal(host.sent.length, 1);
  assert.equal(app.drafts.getText("c"), "");
});

test("let go of on unpair, it is in no composer and goes to no other server", async () => {
  const host = server();
  const app = open(host);
  app.start();
  host.line.answers = false;
  const sent = app.write("For this one");
  app.connection(false);
  app.sends.clear();
  host.taken.length = 0;
  const next = open(host, app.storage);
  next.start();
  host.line.answers = true;
  next.connection(true);
  await settled();
  assert.equal(host.taken.length, 0);
  assert.deepEqual([next.drawn(), next.drafts.getText("c")], [[], ""]);
  void sent;
});
