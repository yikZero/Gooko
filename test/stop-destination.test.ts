// Where a message is once a Stop was pressed, for each step of its way to the model at which that Stop can meet it (the
// table in docs/guardrails/waiting-messages.md, I1b). It is in the conversation, or in the Stop's answer, from which the
// device puts it into the composer. Against a scripted agent (test/fixtures/fake-agent.mjs) that is slow at that step.
import assert from "node:assert/strict";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { ConversationHost } from "../src/conversations.ts";
import { gookoHome, prepareHome } from "../src/home.ts";
import type { Command, ServerMessage } from "../src/protocol.ts";
import { scratch, TEST_MAIN, TEST_USER, testStore, until } from "./helpers.ts";

const FAKE_AGENT = fileURLToPath(new URL("./fixtures/fake-agent.mjs", import.meta.url));
const DEVICE = {
  ...{ deviceId: "d1", userId: TEST_USER, role: "owner" as const, deviceName: "Mac", isLocal: true, platform: "macos" as const },
  ...{ remoteAddress: "", connectedAt: 0, lastActiveAt: 0 },
};
type Ack = Extract<ServerMessage, { t: "ack" }>;

function lab(t: TestContext, env: Record<string, string> = {}, kind: "assistant" | "run" = "assistant") {
  const dir = scratch("stop-destination");
  const home = gookoHome({ GOOKO_HOME: dir });
  prepareHome(home);
  const store = testStore(join(dir, "app.sqlite"));
  const host = new ConversationHost(home, store, {
    model: "test/mock",
    stopTimeoutMs: 300,
    prepare: async (_argv, given) => ({ argv: [process.execPath, FAKE_AGENT], env: { ...given, ...env } }),
  });
  host.create("c1", kind, dir, "", TEST_USER);
  const snapshot = () => host.snapshot("c1") as Extract<ServerMessage, { t: "snapshot" }>;
  t.after(async () => {
    await host.drainAll(1000);
    store.close();
  });
  let stops = 0;
  return {
    host,
    store,
    snapshot,
    /** From the person's device, as src/server.ts has it; the message is its own key. */
    send: (message: string, type: "prompt" | "follow_up" | "steer" = "follow_up") =>
      host.command(message, "c1", { type, message } as Command, DEVICE, undefined, true) as Promise<Ack>,
    stop: () => host.command(`stop-${++stops}`, "c1", { type: "abort" }, DEVICE, undefined, true) as Promise<Ack>,
    async turn(message: string) {
      await host.command(message, "c1", { type: "prompt", message }, DEVICE, undefined, true);
      await until(() => store.entries("c1", 50).some(({ entry }) => JSON.stringify(entry).includes(message)), "the turn to run");
    },
    /** It is held at this step for 300 ms. */
    getsThere: () => new Promise((resolve) => setTimeout(resolve, 100)),
    said: (words: string) => store.entries("c1", 50).some(({ entry }) => JSON.stringify(entry).includes(words)),
    unsent: () => snapshot().unsent.map(({ id }) => id),
  };
}
type Lab = ReturnType<typeof lab>;
const dropped = (ack: Ack) => (ack.dropped ?? []).map(({ id }) => id);

interface Step {
  readonly at: string;
  readonly env?: Record<string, string>;
  /** Up to the moment in which the Stop is pressed: what the device was told of each message it sent. */
  readonly sends: (l: Lab) => Promise<readonly Promise<Ack>[]>;
  readonly back?: readonly string[];
  readonly stays?: readonly string[];
  /** Its agent does not live through the Stop, which says so. */
  readonly fails?: true;
}
const during =
  (turn: string, ...messages: readonly string[]) =>
  async (l: Lab) => {
    await l.turn(turn);
    const sent = messages.map((message) => l.send(message));
    await l.getsThere();
    return sent;
  };

const STEPS: readonly Step[] = [
  { at: "Gooko still starts its agent", env: { FAKE_AGENT_STATE_MS: "300" }, sends: async (l) => [l.send("first words", "prompt")], back: ["first words"] },
  {
    at: "it waits at Gooko, behind one the agent has no place for yet",
    sends: during("hold", "slow to place", "behind it"),
    back: ["slow to place", "behind it"],
  },
  {
    at: "a compaction keeps it out",
    sends: async (l) => {
      await l.turn("compact forever");
      await until(() => l.snapshot().turn?.now.is === "organizing", "the compaction to begin");
      const sent = [l.send("after it", "prompt")];
      await l.getsThere();
      return sent;
    },
    back: ["after it"],
  },
  { at: "it waits in the agent, whose answer is on its way", sends: during("hold", "slow to queue"), back: ["slow to queue"] },
  { at: "the agent finds it and the Stop together", sends: during("hold", "busy when it comes"), back: ["busy when it comes"] },
  {
    at: "it waits in the agent, answered",
    sends: async (l) => {
      await l.turn("hold");
      const sent = [l.send("one"), l.send("two", "steer")];
      await Promise.all(sent);
      return sent;
    },
    back: ["one", "two"],
  },
  { at: "the agent is about to refuse it", sends: during("hold", "refused late"), back: ["refused late"] },
  { at: "the model has read it, and the answer is on its way", sends: during("hold", "read at once"), stays: ["read at once"] },
  {
    at: "the model has read it, and the agent dies of the Stop",
    sends: during("die on stop", "read at once"),
    stays: ["read at once"],
    fails: true,
  },
  {
    at: "a turn has begun with it, and is not stored yet",
    sends: async (l) => {
      await l.turn("hello");
      await until(() => !l.host.isBusy("c1"), "the first turn to end");
      const sent = [l.send("slow to start", "prompt")];
      await l.getsThere();
      return sent;
    },
    stays: ["slow to start"],
  },
  {
    at: "the agent answers nothing any more",
    sends: async (l) => {
      await l.turn("hang");
      await l.send("waits");
      const sent = [l.send("slow to queue"), l.send("behind it")];
      await l.getsThere();
      return sent;
    },
    back: ["waits", "slow to queue", "behind it"],
    fails: true,
  },
  {
    at: "the agent dies of the Stop",
    sends: async (l) => {
      await l.turn("die on stop");
      await l.send("waits");
      const sent = [l.send("slow to place")];
      await l.getsThere();
      return sent;
    },
    back: ["waits", "slow to place"],
    fails: true,
  },
];

for (const { at, env, sends, back = [], stays = [], fails } of STEPS)
  test(`stopped while ${at}: ${back.length > 0 ? "it is in the Stop's answer" : "it stays in the conversation"}, and nowhere else`, async (t) => {
    const l = lab(t, env);
    const sent = await sends(l);
    const answer = await l.stop();
    // Decided by now: whoever asks hears the same from here on.
    assert.equal(answer.status, fails ? "failed" : "accepted");
    assert.deepEqual(dropped(answer).sort(), [...back].sort());
    assert.deepEqual(l.unsent().sort(), [...back].sort(), "kept until a device has it");
    for (const key of back) assert.deepEqual(l.host.received(key, "c1"), { received: true, givenBack: "unsent" });
    for (const key of stays) assert.deepEqual(l.host.received(key, "c1"), { received: true });
    // Told that it failed, the device that sent it would put it into the draft as well.
    for (const ack of await Promise.all(sent)) assert.equal(ack.status, "accepted");
    l.host.dismissInterrupted("c1", back);
    await until(() => !l.host.isBusy("c1") && stays.every(l.said), "all of it to be over", 3000);
    assert.deepEqual(l.unsent(), [], "its hand-off, over only now, does not bring it back");
    if (back.length === 0) return;
    await l.turn("go on");
    assert.deepEqual(back.filter(l.said), [], "no agent got it");
  });

test("two Stops at once: each message is in the answer of one of them", async (t) => {
  const l = lab(t);
  await l.turn("hold");
  await l.send("waits");
  void l.send("slow to queue");
  void l.send("behind it");
  await l.getsThere();
  const answers = await Promise.all([l.stop(), l.stop()]);
  assert.deepEqual(answers.flatMap(dropped).sort(), ["behind it", "slow to queue", "waits"]);
});

test("a message the model got and lost as its agent died of a Stop shows as unsent: that Stop was answered before", async (t) => {
  const l = lab(t);
  await l.turn("hold");
  const sent = l.send("read and lost", "steer");
  await l.getsThere();
  assert.deepEqual(dropped(await l.stop()), []);
  assert.equal((await sent).status, "accepted");
  await until(() => l.unsent().length > 0, "it to show as unsent");
  assert.deepEqual([l.unsent(), l.said("read and lost")], [["read and lost"], false]);
});

test("what comes back after a Stop was answered is in the answer of one that still waits", async (t) => {
  const l = lab(t);
  await l.turn("hold");
  void l.send("read and lost", "steer");
  await l.getsThere();
  assert.deepEqual(dropped(await l.stop()), []);
  // The agent dies of the first one's other half.
  assert.deepEqual(dropped(await l.stop()), ["read and lost"]);
});

test("whoever keeps its message itself is told that a Stop kept it from the agent, and no device gets it", async (t) => {
  const l = lab(t);
  await l.turn("hold");
  const message = "slow to place";
  // An assistant's, and the first message of a task, which the task keeps (src/sessions/lifecycle.ts).
  const theirs = l.host.command("theirs", "c1", { type: "follow_up", message }, undefined, { kind: "assistant", conversationId: TEST_MAIN });
  await l.getsThere();
  const first = l.host.command("first", "c1", { type: "follow_up", message }, DEVICE);
  assert.deepEqual(dropped(await l.stop()), []);
  for (const ack of (await Promise.all([theirs, first])) as Ack[]) assert.equal(ack.status, "failed");
  assert.deepEqual(l.unsent(), []);
});

test("a message being handed over as its agent dies without a Stop is given back too, once its sender let go of it", async (t) => {
  // Nobody goes on with a routine's run.
  const l = lab(t, {}, "run");
  await l.turn("hold");
  const sent = l.send("slow to queue");
  await l.getsThere();
  assert.equal((await l.send("slow to queue")).status, "duplicate");
  l.host.kill("c1");
  await sent;
  await until(() => !l.host.isBusy("c1"), "it to be over");
  assert.deepEqual(l.unsent(), ["slow to queue"]);
});
