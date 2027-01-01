// A message sent from the desktop's composer until the server has it (apps/desktop/src/messageSends.ts): where its words
// are when the connection goes before the answer came.
import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { Commands } from "../apps/desktop/src/commands.ts";
import { createDraftStore, type StorageLike } from "../apps/desktop/src/drafts.ts";
import { t as text } from "../apps/desktop/src/i18n.ts";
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
  const line = { up: true, arrives: true, answers: true, tells: true, refuses: "", givenBack: undefined as "unsent" | "taken" | undefined };
  const asked: string[] = [];
  return { taken, sent, asked, line };
}

/** The window: its client, composer draft and outbox. Another one on the same disk is the app opened anew. */
function open(host: ReturnType<typeof server>, storage = disk()) {
  const { line, taken, sent, asked } = host;
  const drafts = createDraftStore({ storage, debounceMs: 0, cloudDebounceMs: 0, attachWindowListeners: false });
  const pushed: string[] = [];
  drafts.setCloudPusher(async (_key, text) => void pushed.push(text));
  const sends = new MessageSends(drafts, storage);
  const received = async (_conversation: string, key: string) => {
    asked.push(key);
    if (!line.up || !line.tells) throw new Error("disconnected");
    return { received: taken.some((one) => one.key === key) };
  };
  const commands: Commands = new Commands(async (message: ClientMessage) => {
    if (!line.up || message.t !== "command") return false;
    const { key, command } = message;
    sent.push(key);
    if (!line.arrives) return true;
    const again = taken.some((one) => one.key === key);
    if (!again && !line.refuses) taken.push({ key, text: (command as { message: string }).message });
    if (line.answers) {
      queueMicrotask(() =>
        commands.ack(
          line.givenBack
            ? { t: "ack", key, status: "duplicate", givenBack: line.givenBack }
            : line.refuses
              ? { t: "ack", key, status: "failed", error: line.refuses }
              : { t: "ack", key, status: again ? "duplicate" : "accepted" },
        ),
      );
    }
    return true;
  }, received);
  const dismissed: string[] = [];
  const listeners = new Set<() => void>();
  const client = {
    status: line.up ? "connected" : "offline",
    onChange: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    command: (conversation: string, command: Command, key = "", sentAt?: number) => commands.send(conversation, command, key, sentAt),
    received,
    dismissUnsent: (_conversation: string, keys: readonly string[]) => void dismissed.push(...keys),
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
    pushed,
    dismissed,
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

  // Not known yet what became of it.
  Object.assign(host.line, { answers: true, tells: false });
  app.connection(true);
  await settled();
  assert.equal(app.sends.notSent("c")?.status, "unknown");
  assert.equal(await app.write("The first"), true);
  assert.equal(host.taken.length, 2);
});

/** A message sent long ago is back in the composer, in doubt; the connection is still gone. */
async function putBack(t: TestContext, arrives: boolean, more: Partial<OutgoingMessage> = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000_000 });
  const host = server();
  const app = open(host);
  app.start();
  Object.assign(host.line, { arrives, answers: false });
  const sent = app.write("The first", more);
  app.connection(false);
  t.mock.timers.tick(5 * MINUTE);
  assert.equal(await sent, false);
  assert.equal(app.drafts.getText("c"), "The first");
  assert.equal(app.sends.notSent("c")?.status, "unknown");
  return { host, app };
}

const FILE = { id: "1".repeat(64), name: "shot.png", size: 12, mediaType: "image/png" };
const QUOTE = { text: "It failed.", seq: 3 };

for (const known of ["the conversation shows it", "the server says so"] as const) {
  const learn = async ({ host, app }: Awaited<ReturnType<typeof putBack>>) => {
    host.line.tells = known === "the server says so";
    app.connection(true);
    if (!host.line.tells) app.sends.stored("c", (key) => key === host.taken[0]?.key);
    await settled();
    assert.equal(app.sends.notSent("c"), undefined);
  };

  test(`back in the composer, and it had arrived (${known}): it leaves with its files and quote, here and on other devices`, async (t) => {
    const back = await putBack(t, true, { files: [FILE], quote: QUOTE });
    const shown: string[] = [];
    back.app.drafts.subscribeRemote("c", (text) => shown.push(text));
    await learn(back);
    const { drafts, pushed } = back.app;
    assert.deepEqual([drafts.getText("c"), drafts.getAttachments("c"), drafts.getQuote("c")], ["", [], undefined]);
    assert.deepEqual(shown, [""], "the open composer is told");
    assert.equal(pushed.at(-1), "");
  });

  for (const [what, change] of [
    ["a character", (drafts: ReturnType<typeof open>["drafts"]) => drafts.setText("c", "The first!")],
    ["its quote", (drafts: ReturnType<typeof open>["drafts"]) => drafts.setQuote("c", undefined)],
    ["its files", (drafts: ReturnType<typeof open>["drafts"]) => drafts.removeAttachment("c", drafts.getAttachments("c")[0]?.id ?? "")],
  ] as const) {
    test(`back in the composer, and it had arrived (${known}), but ${what} was changed: the draft is the person's`, async (t) => {
      const back = await putBack(t, true, { files: [FILE], quote: QUOTE });
      change(back.app.drafts);
      const { drafts } = back.app;
      const draft = () => [drafts.getText("c"), drafts.getAttachments("c").length, drafts.getQuote("c")];
      const before = draft();
      await learn(back);
      assert.deepEqual(draft(), before);
    });
  }
}

test("back in the composer, and it had not arrived: that is said instead of the doubt, once the server can be asked", async (t) => {
  const { host, app } = await putBack(t, false);
  host.line.tells = false;
  app.connection(true);
  await settled();
  assert.equal(app.sends.notSent("c")?.status, "unknown");
  app.connection(false);
  host.line.tells = true;
  app.connection(true);
  await settled();
  assert.deepEqual(app.sends.notSent("c"), { status: "failed", error: text("error.notSentInTime") });
  assert.equal(app.drafts.getText("c"), "The first");
  assert.equal(host.taken.length, 0, "it does not go by itself");
});

test("back in the composer and tried again without a connection: in doubt as before, and settled over the next one", async (t) => {
  const { host, app } = await putBack(t, false);
  assert.equal(await app.write("The first"), false);
  assert.equal(app.sends.notSent("c")?.status, "unknown");
  app.connection(true);
  await settled();
  assert.equal(app.sends.notSent("c")?.error, text("error.notSentInTime"));
  assert.equal(app.drafts.getText("c"), "The first");
  assert.equal(host.taken.length, 0);
});

test("sent again and on its way, it is known to have arrived: the same words written since are the next message", async (t) => {
  const { host, app } = await putBack(t, true);
  host.line.tells = false;
  app.connection(true);
  await settled();
  void app.write("The first");
  app.drafts.setText("c", "The first");
  app.sends.stored("c", (key) => key === host.taken[0]?.key);
  assert.equal(app.drafts.getText("c"), "The first");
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

test("sent again and given back beside a full tray: what had no room is still shown as unsent", async () => {
  const file = (n: number) => ({ id: String(n).repeat(64), name: `${n}.png`, size: 12, mediaType: "image/png" });
  for (const room of [true, false]) {
    const host = server();
    const storage = disk();
    const message = { conversation: "c", how: "prompt", mode: "prompt", text: "why?", files: [file(0)], written: true, key: "k-again", again: true };
    storage.setItem("gooko.outbox.v1", JSON.stringify([{ ...message, sentAt: Date.now() }]));
    const app = open(host, storage);
    const others = Array.from({ length: room ? 9 : 10 }, (_, n) => ({ ...file(0), id: `${n}`.repeat(63).concat("f"), name: `other ${n}.png` }));
    app.drafts.putBack("c", [{ text: "since", files: others } as never]);
    host.line.givenBack = "unsent";
    app.start();
    await settled();
    assert.equal(app.drafts.getText("c"), "why?\n\nsince");
    assert.equal(app.drafts.getAttachments("c").length, 10);
    assert.deepEqual(app.dismissed, room ? ["k-again"] : []);
  }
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
