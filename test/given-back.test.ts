// A message whose sender lost the answer, and that a Stop on another device gave back meanwhile. Two windows of the
// desktop app (their client, drafts and outbox) on a real server over real sockets: whatever one of them learns and when,
// the words are with their person, and once. The iPhone's side: LostAnswerTests, on the answers in fixtures/given-back.json.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import type { ConnectionStatus } from "../apps/desktop/src/client.ts";
import { createDraftStore, type StorageLike } from "../apps/desktop/src/drafts.ts";
import { MessageSends } from "../apps/desktop/src/messageSends.ts";
import { ConversationHost } from "../src/conversations.ts";
import { Gooko } from "../src/gooko.ts";
import { gookoHome, prepareHome } from "../src/home.ts";
import { type ClientMessage, PROTOCOL_VERSION, type ServerMessage } from "../src/protocol.ts";
import { startServer } from "../src/server.ts";
import { shutDown } from "../src/shut-down.ts";
import { ensureTlsIdentity } from "../src/tls.ts";
import { scratch, TEST_MAIN, testStore, until } from "./helpers.ts";

const FAKE_PI = fileURLToPath(new URL("./fixtures/fake-agent.mjs", import.meta.url));
const ANSWERS = JSON.parse(readFileSync(new URL("./fixtures/given-back.json", import.meta.url), "utf8"));
const WORDS = "one more thing";
const MINUTE = 60_000;

Object.assign(globalThis, { localStorage: { getItem: () => "en" }, document: { documentElement: { dataset: {} } } });

/** The clock can be put forward; what waits to give up on an old message (five minutes) waits for that. */
const real = { now: Date.now, setTimeout: globalThis.setTimeout };
let ahead = 0;
const givingUp = new Set<() => void>();
Date.now = () => real.now() + ahead;
globalThis.setTimeout = ((run: () => void, ms = 0, ...rest: never[]) => {
  if (ms <= 4.5 * MINUTE || ms > 5 * MINUTE) return real.setTimeout(run, ms, ...rest);
  givingUp.add(run);
  return real.setTimeout(() => {}, 0);
}) as typeof setTimeout;

function disk(): StorageLike {
  const data = new Map<string, string>();
  return { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => void data.set(key, value), removeItem: (key) => void data.delete(key) };
}

async function setup(t: test.TestContext, name: string) {
  const dir = scratch(name);
  const home = gookoHome({ GOOKO_HOME: dir });
  prepareHome(home);
  const store = testStore(join(dir, "app.sqlite"));
  const host = new ConversationHost(home, store, {
    model: "test/mock",
    stopTimeoutMs: 300,
    // It says that a message waits before it answers for it, as the real one does: a Stop comes in between here each time.
    prepare: async (_argv, env) => ({ argv: [process.execPath, FAKE_PI], env: { ...env, FAKE_AGENT_QUEUE_MS: "60" } }),
  });
  const gooko = new Gooko(home, store, host, { scheduler: false, autoGreet: false });
  const server = await startServer({ host, gooko, store, tls: ensureTlsIdentity(join(dir, "tls")), port: 0, bind: "127.0.0.1" });
  const { GookoClient } = await import("../apps/desktop/src/client.ts");
  givingUp.clear();

  /** The app on one device; opened again on the same `storage`, it is the app started anew. */
  async function open(device = store.registerDevice("Mac"), storage = disk()) {
    let onStatus = (_status: ConnectionStatus, _local?: boolean) => {};
    let onMessage = (_message: ServerMessage) => {};
    let socket: WebSocket | undefined;
    /** What comes in is lost, or kept for later. */
    let incoming: "comes" | "is lost" | "is late" = "comes";
    const late: ServerMessage[] = [];
    /** What goes out is lost. */
    let mute = false;
    Object.assign(globalThis, {
      window: {
        addEventListener() {},
        gooko: {
          state: async () => undefined,
          onStatus: (listener: typeof onStatus) => {
            onStatus = listener;
            return () => undefined;
          },
          onMessage: (listener: typeof onMessage) => {
            onMessage = listener;
            return () => undefined;
          },
          send: async (message: ClientMessage) => {
            if (socket?.readyState !== WebSocket.OPEN) return false;
            if (!mute) socket.send(JSON.stringify(message));
            return true;
          },
        },
      },
    });
    const client = new GookoClient();
    const drafts = createDraftStore({ storage, debounceMs: 0, cloudDebounceMs: 0, attachWindowListeners: false });
    const sends = new MessageSends(drafts, storage);
    // As App.tsx and the conversation's page do.
    drafts.setCloudPusher(async (id, text, updatedAt, files, quote) => {
      await client.request("conversations.draft.save", {
        id,
        text,
        updatedAt,
        fileIds: files.map(({ id, name }) => ({ id, name })),
        ...(quote ? { quote } : {}),
      });
    });
    client.setDraftHandlers(
      (snapshot) => drafts.applyRemoteSnapshot(snapshot),
      (draft) => drafts.applyRemoteDraft(draft.conversation, draft.text, draft.updatedAt, draft.files, draft.quote),
    );
    const stopSending = sends.start(client);
    client.subscribe(TEST_MAIN);
    const keys = () => client.view(TEST_MAIN).entries.flatMap((entry) => (entry.kind === "user" && entry.key ? [entry.key] : []));
    client.onChange(() => sends.stored(TEST_MAIN, (key) => keys().includes(key)));

    /** `then`: what becomes of what comes after the welcome. */
    const connect = (then: typeof incoming = "comes") =>
      new Promise<void>((resolve, reject) => {
        const opened = new WebSocket(`wss://127.0.0.1:${server.port}`, { rejectUnauthorized: false });
        socket = opened;
        [incoming, mute] = ["comes", false];
        opened.on("error", reject);
        opened.on("open", () => opened.send(JSON.stringify({ t: "hello", protocol: PROTOCOL_VERSION, token: device.token, platform: "macos" })));
        opened.on("message", (raw) => {
          const message = JSON.parse(String(raw)) as ServerMessage;
          if (message.t === "welcome") onStatus("connected");
          if (incoming === "comes") onMessage(message);
          else if (incoming === "is late") late.push(message);
          if (message.t !== "welcome") return;
          incoming = then;
          resolve();
        });
      });
    const disconnect = () => {
      socket?.terminate();
      onStatus("offline");
    };
    const app = {
      client,
      drafts,
      sends,
      connect,
      disconnect,
      /** `questions`: what it sends, too. */
      losesAnswers(questions = false) {
        [incoming, mute] = ["is lost", questions];
      },
      late,
      /** What was late comes, each on its own as from a socket. */
      async catchUp() {
        for (let message = late.shift(); message; message = late.shift()) {
          onMessage(message);
          await new Promise((resolve) => setImmediate(resolve));
        }
        incoming = "comes";
      },
      draft: () => drafts.getText(TEST_MAIN),
      /** Enter in the composer. */
      press() {
        const sent = sends.send(client, { conversation: TEST_MAIN, how: "follow_up", mode: "follow_up", text: WORDS, written: true });
        drafts.clearSubmitted(TEST_MAIN, new Set());
        return sent;
      },
      /** A Stop, whose messages come back into the draft. `letGo` tells the server that they have. */
      async stop() {
        const result = await client.stop(TEST_MAIN);
        const back = drafts.putBack(TEST_MAIN, "dropped" in result ? (result.dropped ?? []) : []).map(({ id }) => id);
        assert.equal(back.length, 1);
        return { letGo: () => client.request("conversations.unsent.dismiss", { id: TEST_MAIN, keys: back }) };
      },
      reopen: () => {
        stopSending();
        client.dispose();
        return open(device, storage);
      },
    };
    t.after(() => {
      stopSending();
      client.dispose();
      socket?.terminate();
    });
    return app;
  }
  t.after(async () => {
    await server.close();
    await shutDown({ host, gooko, store }, 1000);
  });

  const snapshot = () => host.snapshot(TEST_MAIN) as Extract<ServerMessage, { t: "snapshot" }>;
  return {
    host,
    store,
    open,
    unsentKeys: () => snapshot().unsent.map(({ id }) => id),
    unsent: () => snapshot().unsent.map(({ text }) => text),
    waiting: () => snapshot().dock.queue.find(({ text }) => text === WORDS)?.id,
    saved: () => store.listDrafts()[TEST_MAIN]?.text ?? "",
  };
}
type Setup = Awaited<ReturnType<typeof setup>>;
type App = Awaited<ReturnType<Setup["open"]>>;

/** `a` sends the words in the middle of a turn: they wait on the server unless they are lost on their way (`arrives`), and
 * `a` is offline before it hears so. */
async function sendAndLose(s: Setup, a: App, arrives = true) {
  await s.host.command("turn", TEST_MAIN, { type: "prompt", message: "hold" });
  await until(() => s.host.isRunning(TEST_MAIN), "the turn to run");
  a.losesAnswers(!arrives);
  const sent = a.press();
  if (arrives) await until(() => s.waiting() !== undefined, "the message to wait");
  a.disconnect();
  return sent;
}

/** As above, and five minutes pass: the words are back in the composer, in doubt. */
async function inDoubt(s: Setup, a: App, arrives = true) {
  const sent = sendAndLose(s, a, arrives);
  await until(() => givingUp.size > 0, "the wait to begin");
  ahead += 5 * MINUTE;
  for (const giveUp of [...givingUp]) giveUp();
  givingUp.clear();
  assert.equal(await sent, false);
  assert.deepEqual([a.draft(), a.sends.notSent(TEST_MAIN)?.status], [WORDS, "unknown"]);
}

/** The words are in the one draft both devices show, and nowhere else. */
async function onceInTheDraft(s: Setup, ...apps: App[]) {
  await until(() => s.saved() === WORDS && s.unsent().length === 0 && apps.every((app) => app.draft() === WORDS), "the words to be in the draft", 5000).catch(
    () => {},
  );
  assert.deepEqual(
    { drafts: apps.map((app) => app.draft()), saved: s.saved(), unsent: s.unsent() },
    { drafts: apps.map(() => WORDS), saved: WORDS, unsent: [] },
  );
  assert.ok(!s.store.entries(TEST_MAIN, 50).some(({ entry }) => JSON.stringify(entry).includes(WORDS)), "no agent got them");
}
const notice = (app: App) => app.sends.notSent(TEST_MAIN)?.status;
const settled = (app: App) => until(() => notice(app) !== "unknown" && app.sends.sending().length === 0, "the doubt to be over");

async function both(s: Setup) {
  const [a, b] = [await s.open(), await s.open()];
  await Promise.all([a.connect(), b.connect()]);
  return [a, b] as const;
}

test("in doubt here, stopped and taken back there: the words stay in the draft of both", async (t) => {
  const s = await setup(t, "given-back-taken");
  const [a, b] = await both(s);
  await inDoubt(s, a);
  await (await b.stop()).letGo();
  await a.connect();
  await settled(a);
  await onceInTheDraft(s, a, b);
  assert.equal(notice(a), "given back");
});

test("in doubt here, in the draft there and not let go of yet: the words stay in the draft of both", async (t) => {
  const s = await setup(t, "given-back-not-let-go");
  const [a, b] = await both(s);
  await inDoubt(s, a);
  const { letGo } = await b.stop();
  assert.deepEqual(s.unsent(), [WORDS]);
  await a.connect();
  await settled(a);
  await letGo();
  await onceInTheDraft(s, a, b);
});

for (const letsGo of [true, false])
  test(`sent again in the moment the connection is back, ${letsGo ? "taken back" : "stopped and only in the draft"} there: the words come back to both`, async (t) => {
    const s = await setup(t, `given-back-pressed-${letsGo}`);
    const [a, b] = await both(s);
    await inDoubt(s, a);
    const { letGo } = await b.stop();
    if (letsGo) await letGo();
    let sent: Promise<boolean> | undefined;
    const stop = a.client.onChange(() => {
      if (a.client.status === "connected" && a.draft() === WORDS) sent ??= a.press();
    });
    await a.connect();
    stop();
    assert.equal(await sent, false);
    if (!letsGo) await letGo();
    await onceInTheDraft(s, a, b);
    assert.equal(notice(a), "given back");
    // Once more is a message of its own.
    assert.equal(await a.press(), true);
    await until(() => s.store.entries(TEST_MAIN, 50).some(({ entry }) => JSON.stringify(entry).includes(WORDS)), "the agent to get it");
    await until(() => b.draft() === "" && a.draft() === "", "the draft to be empty");
  });

test("sent again, and the app is closed before the answer: opened anew it has the words back", async (t) => {
  const s = await setup(t, "given-back-closed");
  const [a, b] = await both(s);
  await inDoubt(s, a);
  await (await b.stop()).letGo();
  await a.connect("is lost");
  void a.press();
  await until(() => b.draft() === "", "the draft to be taken");
  a.disconnect();
  const again = await a.reopen();
  assert.equal(again.draft(), "");
  await again.connect();
  await until(() => notice(again) !== undefined, "the answer");
  await onceInTheDraft(s, again, b);
});

for (const minutes of [1, 6])
  test(`still on its way here after ${minutes} min, stopped and taken back there: it is let go of, and not in the draft twice`, async (t) => {
    const s = await setup(t, `given-back-outbox-${minutes}`);
    const [a, b] = await both(s);
    const sent = sendAndLose(s, a);
    await until(() => givingUp.size > 0, "the wait to begin");
    await (await b.stop()).letGo();
    ahead += minutes * MINUTE;
    await a.connect();
    assert.equal(await sent, true);
    await onceInTheDraft(s, a, b);
    assert.equal(notice(a), undefined);
  });

test("in doubt, and it waits for its turn: the words leave both drafts, and a later Stop gives them back to both", async (t) => {
  const s = await setup(t, "given-back-waits");
  const [a, b] = await both(s);
  await inDoubt(s, a);
  await a.connect();
  await until(() => a.draft() === "" && b.draft() === "" && s.saved() === "", "the draft to be empty");
  assert.equal(notice(a), undefined);
  assert.ok(s.waiting());
  await (await b.stop()).letGo();
  await onceInTheDraft(s, a, b);
});

test("stopped and taken back there while the word that it waits is on its way here: what was taken back is newer, and stays", async (t) => {
  const s = await setup(t, "given-back-crossing");
  const [a, b] = await both(s);
  await inDoubt(s, a);
  await a.connect("is late");
  await until(() => a.late.some((message) => message.t === "response" && JSON.stringify(message).includes('"received":true')), "the answer");
  await until(() => b.draft() === WORDS, "the draft from here");
  await (await b.stop()).letGo();
  // What the device here had put back was in that draft already, so it is there twice. Better than not at all.
  const twice = `${WORDS}\n\n${WORDS}`;
  await until(() => s.saved() === twice, "the other draft to be saved");
  await a.catchUp();
  await settled(a);
  await until(() => a.draft() === twice, "what was taken back");
  assert.deepEqual([b.draft(), s.saved()], [twice, twice]);
});

test("in doubt here, and let go of there for good: the words stay here, and nothing is said to have failed", async (t) => {
  const s = await setup(t, "given-back-unwanted");
  const [a, b] = await both(s);
  await inDoubt(s, a);
  await s.host.command("stop", TEST_MAIN, { type: "abort" });
  await b.client.request("conversations.unsent.dismiss", { id: TEST_MAIN, keys: s.unsentKeys() });
  await a.connect();
  await settled(a);
  assert.deepEqual([a.draft(), notice(a)], [WORDS, "given back"]);
});

for (const arrives of [true, false])
  test(`${arrives ? "stopped, and no one took it back" : "lost on its way"}, and the draft was emptied there since: the words that are only here stay, and come back there`, async (t) => {
    const s = await setup(t, `given-back-emptied-${arrives}`);
    const [a, b] = await both(s);
    await inDoubt(s, a, arrives);
    await s.host.command("stop", TEST_MAIN, { type: "abort" });
    assert.deepEqual(s.unsent(), arrives ? [WORDS] : []);
    b.drafts.setText(TEST_MAIN, "something else");
    await until(() => s.saved() === "something else", "the other draft to be saved");
    b.drafts.setText(TEST_MAIN, "");
    await until(() => s.saved() === "", "the other draft to be emptied");
    await a.connect();
    await settled(a);
    await onceInTheDraft(s, a, b);
    a.disconnect();
    await a.connect();
    await onceInTheDraft(s, a, b);
  });

test("one device, in doubt, and the message shows as unsent there too: it is in the draft, and only there", async (t) => {
  const s = await setup(t, "given-back-alone");
  const a = await s.open();
  await a.connect();
  await inDoubt(s, a);
  await s.host.command("stop", TEST_MAIN, { type: "abort" });
  assert.deepEqual(s.unsent(), [WORDS]);
  await a.connect();
  await settled(a);
  await onceInTheDraft(s, a);
  assert.deepEqual(a.client.view(TEST_MAIN).unsent, []);
});

test("what the server says of each, as the iPhone's tests have it", async (t) => {
  const s = await setup(t, "given-back-answers");
  const a = await s.open();
  await a.connect();
  void sendAndLose(s, a);
  await until(() => s.waiting() !== undefined && a.client.status === "offline", "the message to wait");
  const key = s.waiting() ?? "";
  const answers = async () => ({
    get: s.host.received(key, TEST_MAIN),
    ack: { ...(await s.host.command(key, TEST_MAIN, { type: "follow_up", message: WORDS })), key: "KEY" },
  });
  assert.deepEqual(await answers(), ANSWERS.waiting);
  await s.host.command("stop", TEST_MAIN, { type: "abort" });
  assert.deepEqual(await answers(), ANSWERS.unsent);
  s.host.dismissInterrupted(TEST_MAIN, [key]);
  assert.deepEqual(await answers(), ANSWERS.taken);
});
