// The commands of a desktop window until the server answers (apps/desktop/src/commands.ts): what is asked again over the
// next connection, for how long, and what a person is told.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Commands } from "../apps/desktop/src/commands.ts";
import { RequestError } from "../apps/desktop/src/requestError.ts";
import type { ClientMessage, ProjectedEntry } from "../src/protocol.ts";

Object.assign(globalThis, { localStorage: { getItem: () => "en" } });

const settled = () => new Promise<void>((resolve) => setImmediate(resolve));
const prompt = (message: string) => ({ type: "prompt", message }) as const;
const MINUTE = 60_000;

function setup(t: test.TestContext, received: () => Promise<{ received: boolean; error?: string }> = async () => ({ received: false })) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000_000 });
  const line = { up: true };
  const sent: string[] = [];
  const asked: string[] = [];
  const commands = new Commands(
    async (message: ClientMessage) => {
      if (line.up && message.t === "command") sent.push(message.key);
      return line.up;
    },
    async (_conversation, key) => {
      asked.push(key);
      return received();
    },
  );
  commands.connected();
  const lose = (forGood = false) => {
    line.up = false;
    commands.disconnected(forGood);
  };
  const back = () => {
    line.up = true;
    commands.connected();
  };
  return { commands, line, sent, asked, lose, back };
}

test("without an answer as the connection goes, they are asked about again over the next one, in their order", async (t) => {
  const { commands, sent, lose, back } = setup(t);
  const results = [commands.send("c", prompt("one"), "k1"), commands.send("c", prompt("two"), "k2")];
  lose();
  t.mock.timers.tick(2 * MINUTE);
  back();
  await settled();
  assert.deepEqual(sent, ["k1", "k2", "k1", "k2"]);
  commands.ack({ t: "ack", key: "k1", status: "duplicate" });
  commands.ack({ t: "ack", key: "k2", status: "accepted" });
  assert.deepEqual(await Promise.all(results), [{ status: "duplicate" }, { status: "accepted" }]);
});

test("a Stop is not asked about again: another turn may run by then", async (t) => {
  const { commands, sent, lose, back } = setup(t);
  const stop = commands.send("c", { type: "abort" }, "stop");
  lose();
  assert.equal((await stop).status, "unknown");
  back();
  await settled();
  assert.deepEqual(sent, ["stop"]);
});

test("one sent without a connection has failed, and what is stored in the conversation has arrived", async (t) => {
  const { commands, lose } = setup(t);
  const first = commands.send("c", prompt("one"), "k1");
  const entry = { seq: 1, id: "e1", kind: "user", text: "one", key: "k1" } as ProjectedEntry;
  commands.stored("other", [entry]);
  lose();
  commands.stored("c", [entry]);
  assert.deepEqual(await first, { status: "accepted" });
  const second = await commands.send("c", prompt("two"), "k2");
  assert.ok(second.status === "failed" && second.unsent);
});

test("without a connection for long, what is old comes back newest first; another conversation's waits its own time", async (t) => {
  const { commands, sent, lose, back } = setup(t);
  const ended: string[] = [];
  const send = (conversation: string, key: string) => void commands.send(conversation, prompt(key), key).then(({ status }) => ended.push(`${key} ${status}`));
  send("c", "k1");
  t.mock.timers.tick(2 * MINUTE);
  send("c", "k2");
  send("other", "k3");
  lose();
  t.mock.timers.tick(3 * MINUTE - 1);
  await settled();
  assert.deepEqual(ended, []);
  t.mock.timers.tick(1);
  await settled();
  assert.deepEqual(ended, ["k2 unknown", "k1 unknown"]);
  sent.length = 0;
  back();
  assert.deepEqual(sent, ["k3"]);
});

test("attempts to connect that fail do not put it off: what is old comes back though one is made every few seconds", async (t) => {
  const { commands, lose } = setup(t);
  const sent = commands.send("c", prompt("one"), "k1");
  lose();
  for (let passed = 0; passed < 5 * MINUTE; passed += 5000) {
    t.mock.timers.tick(5000);
    lose();
  }
  assert.equal((await Promise.race([sent, settled()]))?.status, "unknown");
});

test("as the computer wakes from a long sleep, an old one waits for the connection, and is then only asked about", async (t) => {
  for (const received of [true, false]) {
    await t.test(received ? "it had arrived" : "it had not", async (t) => {
      const { commands, sent, asked, lose, back } = setup(t, async () => ({ received }));
      const result = commands.send("c", prompt("one"), "k1");
      lose();
      // No timer runs while it sleeps: the clock alone goes on.
      t.mock.timers.setTime(Date.now() + 60 * MINUTE);
      await settled();
      back();
      assert.equal((await result).status, received ? "duplicate" : "failed");
      assert.deepEqual([sent, asked], [["k1"], ["k1"]]);
    });
  }
});

test("asking about an old one that the connection cuts off is done again with the next; a server that cannot say leaves it open", async (t) => {
  const answers = [
    () => Promise.reject(new RequestError({ code: "unavailable", message: "gone" })),
    () => Promise.reject(new RequestError({ code: "invalid", message: "Unknown method" } as never)),
  ];
  const { commands, asked, back } = setup(t, () => answers.shift()!());
  const result = commands.send("c", prompt("one"), "k1", Date.now() - 60 * MINUTE);
  await settled();
  back();
  assert.equal((await result).status, "unknown");
  assert.deepEqual(asked, ["k1", "k1"]);
});

test("a restarting server is asked again until the new one takes it, and its refusal is the answer", async (t) => {
  const { commands, sent, lose, back } = setup(t);
  const result = commands.send("c", prompt("one"), "k1");
  commands.ack({ t: "ack", key: "k1", status: "restarting", error: "Gooko is restarting" });
  t.mock.timers.tick(2000);
  assert.equal(sent.length, 2);
  commands.ack({ t: "ack", key: "k1", status: "restarting", error: "Gooko is restarting" });
  lose();
  t.mock.timers.tick(MINUTE);
  back();
  assert.equal(sent.length, 3);
  commands.ack({ t: "ack", key: "k1", status: "failed", error: "no model" });
  assert.deepEqual(await result, { status: "failed", error: "no model" });
});

test("no connection as it is sent, and there is one before that is known: it is not said to be unsent after it went", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const first = Promise.withResolvers<boolean>();
  const outs = [first.promise, Promise.resolve(true)];
  const commands = new Commands(
    () => outs.shift()!,
    async () => ({ received: false }),
  );
  const result = commands.send("c", prompt("one"), "k1");
  commands.connected();
  first.resolve(false);
  await settled();
  commands.ack({ t: "ack", key: "k1", status: "accepted" });
  assert.deepEqual(await result, { status: "accepted" });
});

test("a connection that turns out to be gone as it is sent: it goes over the next one", async (t) => {
  const { commands, line, sent, lose, back } = setup(t);
  line.up = false;
  const result = commands.send("c", prompt("one"), "k1");
  await settled();
  lose();
  back();
  assert.deepEqual(sent, ["k1"]);
  commands.ack({ t: "ack", key: "k1", status: "accepted" });
  assert.deepEqual(await result, { status: "accepted" });
});

test("on unpair nothing waits for the next server", async (t) => {
  const { commands, sent, lose, back } = setup(t);
  const result = commands.send("c", prompt("one"), "k1");
  lose(true);
  assert.equal((await result).status, "unknown");
  back();
  assert.deepEqual(sent, ["k1"]);
});
