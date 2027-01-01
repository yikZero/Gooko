// ConversationHost against a scripted Pi child (test/fixtures/fake-agent.mjs): what clients see when the child dies or hangs.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ConversationHost, type SettledRun } from "../src/conversations.ts";
import { gookoHome, prepareHome } from "../src/home.ts";
import { defaultMaxProcesses } from "../src/process-room.ts";
import type { ServerMessage } from "../src/protocol.ts";
import type { NowIs } from "../src/shared/live-turn.ts";
import { scratch, TEST_MAIN, TEST_USER, testStore, until } from "./helpers.ts";
import { endsTurn, NOTHING, take } from "./turn-reader.ts";

const FAKE_PI = fileURLToPath(new URL("./fixtures/fake-agent.mjs", import.meta.url));

function fakeHost(name: string, options: { compactionWaitMs?: number; maxProcesses?: number; stopTimeoutMs?: number; env?: Record<string, string> } = {}) {
  const dir = scratch(name);
  const home = gookoHome({ GOOKO_HOME: dir });
  prepareHome(home);
  const store = testStore(join(dir, "app.sqlite"));
  const host = new ConversationHost(home, store, {
    model: "test/mock",
    stopTimeoutMs: 300,
    ...options,
    prepare: async (_argv, env) => ({ argv: [process.execPath, FAKE_PI], env }),
  });
  host.create("c1", "assistant", dir, "", TEST_USER);
  const frames: ServerMessage[] = [];
  host.watchConversation("c1", (message) => frames.push(message));
  return { host, store, frames };
}

/** What the turn was at with each frame, undefined while none goes on. */
const nows = (frames: readonly ServerMessage[]): readonly (NowIs | undefined)[] => {
  let view = NOTHING;
  return frames.map((frame) => {
    view = take(view, frame);
    return view.turn?.now;
  });
};

const isQueued = (now: NowIs | undefined) => now?.is === "starting" && now.queued === true;

const queueFrames = (frames: readonly ServerMessage[]) => frames.flatMap((f) => (f.t === "dock" ? [f.dock.queue as readonly unknown[]] : []));

/** The person's own device: what it sends is theirs to get back. */
const device = {
  deviceId: "d1",
  userId: TEST_USER,
  role: "owner",
  deviceName: "Mac",
  isLocal: true,
  platform: "macos",
  remoteAddress: "",
  connectedAt: 0,
  lastActiveAt: 0,
} as const;

/** What a snapshot shows as unsent, newest snapshot last. */
const unsentFrames = (frames: readonly ServerMessage[]) => frames.flatMap((f) => (f.t === "snapshot" ? [f.unsent.map((m) => m.text)] : []));

test("a message that waited for a turn whose child died is shown as unsent when the next one does not have it", async () => {
  const { host, store, frames } = fakeHost("host-exit-queue");
  try {
    assert.equal((await host.command("k1", "c1", { type: "prompt", message: "hold" })).t, "ack");
    await until(() => host.isRunning("c1"), "the run to start");
    const queued = await host.command("k2", "c1", { type: "follow_up", message: "later" });
    assert.deepEqual(queued, { t: "ack", key: "k2", status: "accepted", disposition: "queued" });
    await until(() => queueFrames(frames).at(-1)?.length === 1, "the queued message to be shown");
    host.kill("c1");
    await until(() => queueFrames(frames).at(-1)?.length === 0, "it to leave the queue");
    await until(() => unsentFrames(frames).at(-1)?.includes("later") === true, "it to show as unsent");
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

test("Stop answers with the person's own messages that were still waiting, so their device can put them back", async () => {
  const { host, store, frames } = fakeHost("host-stop-dropped");
  try {
    assert.equal((await host.command("k1", "c1", { type: "prompt", message: "hold" })).t, "ack");
    await until(() => host.isRunning("c1"), "the run to start");
    const shotId = "a".repeat(64);
    const shot = { id: shotId, name: "shot.png", mediaType: "image/png", size: 10 };
    store.files.upsertFile({ id: shotId, sniffedType: "image/png", size: 10 });
    store.files.insertRef({ fileId: shotId, conversationId: "c1", entryId: "__staged__", role: "upload", name: "shot.png", mediaType: "image/png" });
    await host.command("k2", "c1", { type: "steer", message: "look at this", fileIds: [{ id: shotId, name: "shot.png" }] }, device);
    await host.command("k3", "c1", { type: "follow_up", message: "then that" }, device);
    // An assistant's hand-over and a routine's follow-up waiting there are not the person's to take back.
    await host.command("k4", "c1", { type: "follow_up", message: "from an assistant" }, device, { kind: "assistant", conversationId: TEST_MAIN });
    await host.command("k4b", "c1", { type: "follow_up", message: "from a routine" });
    await until(() => queueFrames(frames).at(-1)?.length === 4, "the four to be queued");

    const stopped = await host.command("k5", "c1", { type: "abort" });
    assert.equal(stopped.t === "ack" && stopped.status, "accepted");
    const dropped = (stopped.t === "ack" && stopped.dropped) || [];
    assert.deepEqual(
      dropped.map((item) => ({ mode: item.mode, text: item.text, files: item.files })),
      [
        { mode: "steer", text: "look at this", files: [shot] },
        { mode: "follow_up", text: "then that", files: undefined },
      ],
    );
    assert.deepEqual(queueFrames(frames).at(-1), []);
    // Nothing waiting: a Stop has nothing to hand back.
    await until(() => !host.isRunning("c1"), "the run to stop");
    assert.deepEqual(await host.command("k6", "c1", { type: "abort" }), { t: "ack", key: "k6", status: "accepted" });
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

test("a message that came as a run ended shows, and the conversation goes on, until the next run has stored it", async () => {
  const { host, store, frames } = fakeHost("host-between-runs");
  try {
    await host.command("k1", "c1", { type: "prompt", message: "hold" });
    await until(() => host.isRunning("c1"), "the run to start");
    await host.command("k2", "c1", { type: "follow_up", message: "hold, as it ends" }, device);
    const seen: { shown: number; runs: boolean }[] = [];
    await until(() => {
      const snapshot = host.snapshot("c1");
      if (snapshot.t !== "snapshot") return false;
      if (snapshot.entries.some((entry) => entry.kind === "user" && entry.text === "hold, as it ends")) return true;
      const compacts = nows(frames).some((now) => now?.is === "organizing");
      if (compacts) seen.push({ shown: queueFrames(frames).at(-1)?.length ?? 0, runs: host.isRunning("c1") });
      return false;
    }, "it to be stored");
    assert.ok(seen.length > 5, "there is a compaction in between");
    assert.deepEqual(
      seen.filter(({ shown, runs }) => shown !== 1 || !runs),
      [],
    );
    await host.command("k3", "c1", { type: "abort" });
    await until(() => !host.isRunning("c1"), "the run to end");
    assert.deepEqual(queueFrames(frames).at(-1), []);
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

test("a turn slow to stop does not keep the person's messages: they come back at once, and stay with the host until a device has them", async () => {
  const { host, store, frames } = fakeHost("host-stop-slow", { stopTimeoutMs: 5000 });
  const unsent = () => {
    const snapshot = host.snapshot("c1");
    return snapshot.t === "snapshot" ? snapshot.unsent.map((m) => [m.id, m.text]) : [];
  };
  const stop = async (key: string) => {
    const ack = await host.command(key, "c1", { type: "abort" }, device, undefined, true);
    return ack.t === "ack" ? ack.dropped?.map((m) => [m.id, m.text]) : undefined;
  };
  try {
    await host.command("k1", "c1", { type: "prompt", message: "linger" }, device, undefined, true);
    await until(() => host.isRunning("c1"), "the run to start");
    await host.command("k2", "c1", { type: "follow_up", message: "one more thing" }, device, undefined, true);
    assert.deepEqual(await stop("s1"), [["k2", "one more thing"]]);
    assert.equal(host.isRunning("c1"), true, "the turn is still ending");
    // The answer may never arrive: whoever connects next still finds the message.
    assert.deepEqual(unsent(), [["k2", "one more thing"]]);

    // Sent again while the turn ends: Pi would leave it in its queue for good. It waits here, and a Stop gives it back too.
    const again = await host.command("k3", "c1", { type: "follow_up", message: "again" }, device, undefined, true);
    assert.equal(again.t === "ack" && again.status, "accepted");
    assert.deepEqual(await stop("s2"), [["k3", "again"]]);
    host.dismissInterrupted("c1", ["k2", "k3"]);
    assert.deepEqual(unsent(), []);

    await host.command("k4", "c1", { type: "follow_up", message: "go on" }, device, undefined, true);
    assert.equal(host.isRunning("c1"), true, "the turn is still ending");
    await until(() => store.entries("c1", 50).some((row) => JSON.stringify(row.entry).includes("echo go on")), "the message sent meanwhile to get its answer");
    assert.equal(store.commandState("k3")?.state, "dismissed", "its hand-off, ended by the Stop, does not bring it back");
    assert.ok(!store.entries("c1", 50).some((row) => /again|one more thing/.test(JSON.stringify(row.entry))));
    assert.deepEqual(unsentFrames(frames).at(-1), []);
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

test("a message goes neither with a child that has to be killed nor with a Stop that is not the person's", async () => {
  for (const [name, message, stopper] of [
    ["hung", "hang", { kind: "owner" }],
    ["lingers", "linger forever", { kind: "owner" }],
    ["dies", "die on stop", { kind: "owner" }],
    ["assistant", "hold", { kind: "assistant", conversationId: TEST_MAIN }],
  ] as const) {
    const { host, store, frames } = fakeHost(`host-stop-lost-${name}`);
    try {
      await host.command("k1", "c1", { type: "prompt", message }, device, undefined, true);
      await until(() => host.isRunning("c1"), "the run to start");
      await host.command("k2", "c1", { type: "follow_up", message: "keep me" }, device, undefined, true);
      await host.command("k3", "c1", { type: "abort" }, undefined, stopper);
      await until(() => !host.isRunning("c1"), "the run to end");
      // No device took it back: it shows by itself.
      await until(() => unsentFrames(frames).at(-1)?.join() === "keep me", `the message to show as unsent (${name})`);
    } finally {
      await host.drainAll(1000);
      store.close();
    }
  }
});

test("a Stop while the queue is being changed gives back what the change left waiting", async () => {
  const { host, store, frames } = fakeHost("host-stop-mutation");
  const send = (key: string, message: string) => host.command(key, "c1", { type: "follow_up", message }, device, undefined, true);
  try {
    await host.command("k1", "c1", { type: "prompt", message: "hold" }, device, undefined, true);
    await until(() => host.isRunning("c1"), "the run to start");
    await send("k2", "slow to queue");
    await send("k3", "second");
    await send("k4", "third");
    const queued = queueFrames(frames).at(-1) as readonly { readonly id: string }[];
    const change = host.updateQueue("c1", { action: "delete", itemId: queued.at(-1)!.id });
    await new Promise(setImmediate);
    await host.command("s1", "c1", { type: "abort" }, device, undefined, true);
    assert.equal((await change).alreadySent, false);
    const snapshot = host.snapshot("c1");
    assert.deepEqual(snapshot.t === "snapshot" && snapshot.unsent.map((m) => m.text), ["slow to queue", "second"]);
    assert.deepEqual(queueFrames(frames).at(-1), []);
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

test("a long message taken out of the queue to be written anew comes back whole, and stays with the host until a device has it", async () => {
  const { host, store, frames } = fakeHost("host-take-back");
  try {
    await host.command("k1", "c1", { type: "prompt", message: "hold" }, device, undefined, true);
    await until(() => host.isRunning("c1"), "the run to start");
    const message = "words ".repeat(2000).trim();
    await host.command("k2", "c1", { type: "follow_up", message }, device, undefined, true);
    const [item] = queueFrames(frames).at(-1) as readonly { readonly id: string }[];
    const { removed } = await host.updateQueue("c1", { action: "delete", itemId: item!.id, giveBack: true });
    assert.deepEqual(
      removed?.map(({ text }) => text),
      [message],
    );
    const unsent = () => store.unsentMessages("c1").map(({ id, text }) => [id, text]);
    assert.deepEqual(unsent(), [["k2", message]], "the answer may be lost");
    host.dismissInterrupted("c1", ["k2"]);
    assert.deepEqual(unsent(), []);
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

test("a message edited just before a Stop comes back as it was edited", async () => {
  const { host, store, frames } = fakeHost("host-stop-edited");
  try {
    await host.command("k1", "c1", { type: "prompt", message: "hold" }, device, undefined, true);
    await until(() => host.isRunning("c1"), "the run to start");
    await host.command("k2", "c1", { type: "follow_up", message: "first words" }, device, undefined, true);
    const [item] = queueFrames(frames).at(-1) as readonly { readonly id: string }[];
    const edit = host.updateQueue("c1", { action: "edit", itemId: item!.id, text: "better words" });
    await new Promise(setImmediate);
    const stop = await host.command("s1", "c1", { type: "abort" }, device, undefined, true);
    assert.equal((await edit).alreadySent, false);
    assert.deepEqual(stop.t === "ack" && stop.dropped?.map((m) => m.text), ["better words"]);
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

test("a message Pi queued but has not answered for comes back once, to its sender", async () => {
  const { host, store } = fakeHost("host-stop-handing");
  try {
    await host.command("k1", "c1", { type: "prompt", message: "hold" }, device, undefined, true);
    await until(() => host.isRunning("c1"), "the run to start");
    const sent = host.command("k2", "c1", { type: "follow_up", message: "slow to queue" }, device, undefined, true);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const stop = await host.command("s1", "c1", { type: "abort" }, device, undefined, true);
    const answer = await sent;
    assert.equal(answer.t === "ack" && answer.status, "failed", "its sender has it back");
    assert.equal(stop.t === "ack" && stop.dropped, undefined);
    const snapshot = host.snapshot("c1");
    assert.deepEqual(snapshot.t === "snapshot" && snapshot.unsent, []);
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

test("a message the model read before a Stop is not called unsent, though its sender hears of it after the Stop", async () => {
  const { host, store } = fakeHost("host-stop-read");
  try {
    await host.command("k1", "c1", { type: "prompt", message: "hold" }, device, undefined, true);
    await until(() => host.isRunning("c1"), "the run to start");
    const sent = host.command("k2", "c1", { type: "steer", message: "read at once" }, device, undefined, true);
    await until(() => store.entries("c1", 10).length === 2, "it to be stored");
    await host.command("s1", "c1", { type: "abort" }, device, undefined, true);
    const answer = await sent;
    assert.equal(answer.t === "ack" && answer.status, "accepted");
    assert.equal(store.commandState("k2")?.state, "sent");
    const snapshot = host.snapshot("c1");
    assert.deepEqual(snapshot.t === "snapshot" && snapshot.unsent, []);
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

test("a message the agent took before a Stop and lost as it died is not called sent: its sender has it back", async () => {
  const { host, store } = fakeHost("host-stop-lost");
  try {
    await host.command("k1", "c1", { type: "prompt", message: "hold" }, device, undefined, true);
    await until(() => host.isRunning("c1"), "the run to start");
    const sent = host.command("k2", "c1", { type: "steer", message: "read and lost" }, device, undefined, true);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await host.command("s1", "c1", { type: "abort" }, device, undefined, true);
    const answer = await sent;
    assert.equal(answer.t === "ack" && answer.status, "failed");
    assert.equal(store.entries("c1", 10).length, 1);
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

test("a message sent the moment before a Stop comes back once, to its sender", async () => {
  const { host, store } = fakeHost("host-stop-at-once");
  try {
    await host.command("k1", "c1", { type: "prompt", message: "hold" }, device, undefined, true);
    await until(() => host.isRunning("c1"), "the run to start");
    const sent = host.command("k2", "c1", { type: "follow_up", message: "busy when it comes" }, device, undefined, true);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const stop = await host.command("s1", "c1", { type: "abort" }, device, undefined, true);
    const answer = await sent;
    assert.equal(answer.t === "ack" && answer.status, "failed", "its sender has it back");
    assert.equal(stop.t === "ack" && stop.dropped, undefined);
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

test("a message sent while a child that will not stop is being ended starts a new one", async () => {
  const { host, store } = fakeHost("host-stop-killed-next");
  try {
    await host.command("k1", "c1", { type: "prompt", message: "linger forever" }, device, undefined, true);
    await until(() => host.isRunning("c1"), "the run to start");
    await host.command("s1", "c1", { type: "abort" }, device, undefined, true);
    await host.command("k2", "c1", { type: "prompt", message: "next" }, device, undefined, true);
    await until(() => store.entries("c1", 50).some((row) => JSON.stringify(row.entry).includes("echo next")), "the message to get its answer");
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

test("Stop ends a run whose child no longer answers", async () => {
  const { host, store, frames } = fakeHost("host-stop-hung");
  const settled: SettledRun[] = [];
  host.setHooks({ settled: (_row, run) => settled.push(run) });
  try {
    assert.equal((await host.command("k1", "c1", { type: "prompt", message: "hang" })).t, "ack");
    await until(() => host.isRunning("c1"), "the run to start");
    assert.equal((await host.command("k2", "c1", { type: "follow_up", message: "later" })).t, "ack");
    await host.command("k3", "c1", { type: "abort" });
    await until(() => frames.some(endsTurn), "the hung child to be stopped");
    // Reported as the owner's Stop, not as a crash, and the follow-up dropped with it is not asked for again.
    assert.deepEqual(
      settled.map((run) => [run.aborted, run.abortedBy?.kind]),
      [[true, "owner"]],
    );
    assert.equal(store.commandState("k2")?.state, "cancelled");
    // The conversation is usable again: the next message starts a fresh child.
    assert.deepEqual(await host.command("k4", "c1", { type: "prompt", message: "again" }), {
      t: "ack",
      key: "k4",
      status: "accepted",
      disposition: "started",
    });
    const snapshot = host.snapshot("c1");
    assert.deepEqual(snapshot.t === "snapshot" && snapshot.unsent, []);
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

test("a command refused while an update holds the server leaves its key unused, so the same key is taken afterwards", async () => {
  const { host, store } = fakeHost("host-hold-retry");
  try {
    host.beginDrain(true);
    const held = await host.command("k1", "c1", { type: "prompt", message: "hold" });
    assert.equal(held.t === "ack" && held.restarting, true);
    assert.equal(store.commandState("k1"), undefined);
    host.beginDrain(false);
    assert.deepEqual(await host.command("k1", "c1", { type: "prompt", message: "hold" }), {
      t: "ack",
      key: "k1",
      status: "accepted",
      disposition: "started",
    });
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

test("recycling a conversation mid-run stops its process once the run settles", async () => {
  const { host, store } = fakeHost("host-recycle-later");
  try {
    assert.equal((await host.command("k1", "c1", { type: "prompt", message: "hold" })).t, "ack");
    await until(() => host.isRunning("c1"), "the run to start");
    const pid = host.pgid("c1");
    assert.ok(pid);
    assert.equal(await host.recycle("c1"), false, "a running conversation is recycled later, not now");
    assert.equal(host.pgid("c1"), pid);
    await host.command("k2", "c1", { type: "abort" });
    await until(() => host.pgid("c1") === undefined, "the process to stop after the run");
    // The next message starts a fresh process.
    assert.equal((await host.command("k3", "c1", { type: "prompt", message: "again" })).t, "ack");
    await until(() => host.pgid("c1") !== undefined && host.pgid("c1") !== pid, "a new process");
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

test("the process of a conversation that a command will wake is the last to be closed for another, but does not keep it out", async () => {
  const { host, store } = fakeHost("host-room", { maxProcesses: 2 });
  host.setHooks({ awaitsJob: (id) => id !== "c2" });
  const says = async (id: string) => {
    if (id !== "c1") host.create(id, "session", scratch("host-room"), "", TEST_USER);
    assert.equal((await host.command(`k-${id}`, id, { type: "prompt", message: "hi" })).t, "ack");
    await until(() => !host.isRunning(id), `${id} to be done`);
  };
  const open = () => ["c1", "c2", "c3", "c4"].filter((id) => host.pgid(id) !== undefined);
  try {
    for (const id of ["c1", "c2", "c3"]) await says(id);
    assert.deepEqual(open(), ["c1", "c3"], "c1 was used longest ago, but waits");
    await says("c4");
    assert.deepEqual(open(), ["c3", "c4"]);
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

test("work queued as a run settles, with a relaunch pending, goes to a new process rather than the old one", async () => {
  const { host, store } = fakeHost("host-recycle-queued");
  // A wake queued in the settled hook (posting routine results, an MCP continuation) keeps the run's own recycle from
  // closing the child; that work must still not reach it.
  host.setHooks({ settled: () => void host.internal("c1", "/wake") });
  try {
    assert.equal((await host.command("k1", "c1", { type: "prompt", message: "hold" })).t, "ack");
    await until(() => host.isRunning("c1"), "the run to start");
    const pid = host.pgid("c1");
    assert.equal(await host.recycle("c1"), false);
    await host.command("k2", "c1", { type: "abort" });
    await until(() => host.pgid("c1") !== undefined && host.pgid("c1") !== pid, "the queued wake to start a new process");
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

const handoffFrames = (frames: readonly ServerMessage[]) => frames.flatMap((f) => (f.t === "dock" ? [f.dock.handoff] : []));
const compacting = (frames: readonly ServerMessage[]) => nows(frames).some((now) => now?.is === "organizing");

test("a message sent while the conversation compacts is answered at once, shown waiting, and handed over after", async () => {
  const { host, store, frames } = fakeHost("host-compaction-wait");
  try {
    assert.deepEqual(await host.command("k1", "c1", { type: "prompt", message: "compact" }), {
      t: "ack",
      key: "k1",
      status: "accepted",
      disposition: "started",
    });
    // The fake settles and starts compacting in one go, while k1's message is still being stored: a message sent before
    // that would queue behind k1 rather than wait out the compaction.
    await until(() => compacting(frames) && handoffFrames(frames).at(-1)?.length === 0, "the compaction to start, k1 stored");
    assert.deepEqual(await host.command("k2", "c1", { type: "prompt", message: "after" }, undefined, undefined, true), {
      t: "ack",
      key: "k2",
      status: "accepted",
    });
    assert.equal(store.commandState("k2")?.state, "pending", "answered before Pi has it");
    assert.deepEqual(
      handoffFrames(frames)
        .at(-1)
        ?.map((item) => [item.key, item.mode, item.text]),
      [["k2", "prompt", "after"]],
    );
    // Behind it, the next one will queue after the run it starts.
    await host.command("k3", "c1", { type: "prompt", message: "third" }, undefined, undefined, true);
    assert.deepEqual(
      handoffFrames(frames)
        .at(-1)
        ?.map((item) => [item.key, item.mode]),
      [
        ["k2", "prompt"],
        ["k3", "follow_up"],
      ],
    );
    await until(() => store.commandState("k2")?.state === "sent", "the hand-off after the compaction");
    await until(() => handoffFrames(frames).at(-1)?.length === 0, "the waiting messages to leave");
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

test("a message that starts a run is shown waiting until its message is stored", async () => {
  const { host, store, frames } = fakeHost("host-handoff-started");
  try {
    await host.command("k1", "c1", { type: "prompt", message: "hello" });
    await until(() => handoffFrames(frames).at(-1)?.length === 0, "the waiting message to leave");
    const shown = frames.findIndex((f) => f.t === "dock" && f.dock.handoff.length === 1);
    const stored = frames.findIndex((f) => f.t === "turn" && f.entries?.some(({ kind }) => kind === "user"));
    const gone = frames.findIndex((f, at) => at > shown && f.t === "dock" && f.dock.handoff.length === 0);
    assert.ok(shown !== -1 && shown < stored && stored < gone, `shown ${shown}, stored ${stored}, gone ${gone}`);
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

test("a run that is over when its start is heard still shows its message waiting until it is stored", async () => {
  const { host, store, frames } = fakeHost("host-handoff-at-once");
  try {
    await host.command("k1", "c1", { type: "prompt", message: "hello at once" });
    await until(() => handoffFrames(frames).at(-1)?.length === 0, "the waiting message to leave");
    const stored = frames.findIndex((f) => f.t === "turn" && f.entries?.some(({ kind }) => kind === "user"));
    const gone = frames.findIndex((f, at) => at > 0 && f.t === "dock" && f.dock.handoff.length === 0);
    assert.ok(stored !== -1 && stored < gone, `stored ${stored}, gone ${gone}`);
    await until(() => !host.isBusy("c1"), "nothing left waiting on the run");
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

test("a follow-up keeps its id from waiting to queued", async () => {
  const { host, store, frames } = fakeHost("host-handoff-queued");
  try {
    await host.command("k1", "c1", { type: "prompt", message: "hold" });
    await until(() => host.isRunning("c1"), "the run to start");
    await host.command("k2", "c1", { type: "follow_up", message: "later" });
    const waiting = handoffFrames(frames)
      .flat()
      .find((item) => item.key === "k2");
    assert.equal(waiting?.mode, "follow_up");
    await until(() => (queueFrames(frames).at(-1) as { id: string }[] | undefined)?.[0]?.id === waiting?.id, "the same item in the queue");
    assert.deepEqual(handoffFrames(frames).at(-1), []);
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

test("Stop drops a message still waiting for a compaction and reports it, so its text is not lost", async () => {
  const { host, store, frames } = fakeHost("host-compaction-stop");
  try {
    await host.command("k1", "c1", { type: "prompt", message: "compact" });
    await until(() => compacting(frames), "the compaction to start");
    assert.deepEqual(await host.command("k2", "c1", { type: "prompt", message: "after" }, undefined, undefined, true), {
      t: "ack",
      key: "k2",
      status: "accepted",
    });
    await host.command("k3", "c1", { type: "abort" });
    await until(() => store.commandState("k2")?.state === "interrupted", "the waiting message to be dropped");
    await until(() => handoffFrames(frames).at(-1)?.length === 0, "the waiting message to leave");
    assert.deepEqual(unsentFrames(frames).at(-1), ["after"]);
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

test("a message answered while it waited for a compaction and then refused shows as interrupted", async () => {
  const { host, store, frames } = fakeHost("host-compaction-refused");
  try {
    await host.command("k1", "c1", { type: "prompt", message: "compact" });
    await until(() => compacting(frames), "the compaction to start");
    assert.deepEqual(await host.command("k2", "c1", { type: "prompt", message: "refuse this" }, undefined, undefined, true), {
      t: "ack",
      key: "k2",
      status: "accepted",
    });
    await until(() => store.commandState("k2")?.state === "interrupted", "the refusal to be reported");
    assert.deepEqual(unsentFrames(frames).at(-1), ["refuse this"]);
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

test("a message whose sender lost the answer and asked again is not lost when its hand-off then fails", async () => {
  const { host, store, frames } = fakeHost("host-asked-again", { env: { FAKE_AGENT_STATE_MS: "400" } });
  const ask = () => host.command("k1", "c1", { type: "prompt", message: "refuse this" }, device, undefined, true);
  try {
    assert.deepEqual(host.received("k1", "c1"), { received: false });
    const first = ask(); // its answer goes to a connection that is gone by then
    assert.deepEqual(await ask(), { t: "ack", key: "k1", status: "duplicate" });
    const lost = await first;
    assert.equal(lost.t === "ack" && lost.status, "failed");
    // Told "duplicate", the sender let go of the message: it is there as unsent, and asking again does not bring a second one.
    assert.deepEqual(unsentFrames(frames).at(-1), ["refuse this"]);
    assert.deepEqual(await ask(), { t: "ack", key: "k1", status: "duplicate", givenBack: "unsent" });
    assert.deepEqual(host.received("k1", "c1"), { received: true, givenBack: "unsent" });
    host.dismissInterrupted("c1", ["k1"]);
    assert.deepEqual(await ask(), { t: "ack", key: "k1", status: "duplicate", givenBack: "taken" });
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

test("asked what became of a message, the host says why it was refused, and nothing of another conversation's", async () => {
  const { host, store } = fakeHost("host-received");
  try {
    await host.command("k1", "c1", { type: "prompt", message: "refuse this" }, device, undefined, true);
    const { received, error } = host.received("k1", "c1");
    assert.equal(received, false);
    assert.match(error ?? "", /No API key/);
    await host.command("k2", "c1", { type: "prompt", message: "hold" }, device, undefined, true);
    assert.deepEqual(host.received("k2", "c1"), { received: true });
    assert.deepEqual(host.received("k2", "c2"), { received: false });
    const elsewhere = await host.command("k1", "c2", { type: "prompt", message: "refuse this" }, device, undefined, true);
    assert.ok(elsewhere.t === "ack" && elsewhere.status === "failed" && !/No API key/.test(elsewhere.error ?? ""));
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

test("Gooko's own sends during a compaction wait for the hand-off's answer", async () => {
  const { host, store, frames } = fakeHost("host-compaction-internal");
  try {
    await host.command("k1", "c1", { type: "prompt", message: "compact" });
    await until(() => compacting(frames), "the compaction to start");
    const refused = await host.command("k2", "c1", { type: "prompt", message: "refuse this" });
    assert.ok(refused.t === "ack" && refused.key === "k2" && refused.status === "failed");
    // Its words, and the number it has in the server's log.
    assert.match(refused.error ?? "", /^prompt: No API key \(error [0-9a-f]{6}\)$/);
    assert.equal(store.commandState("k2")?.state, "failed");
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

test("Stop ends a compaction that does not end on its own", async () => {
  const { host, store, frames } = fakeHost("host-compaction-stuck-stop");
  try {
    await host.command("k1", "c1", { type: "prompt", message: "compact forever" });
    await until(() => compacting(frames), "the compaction to start");
    await host.command("k2", "c1", { type: "abort" });
    await until(() => nows(frames).at(-1)?.is !== "organizing", "the compaction to end");
    assert.deepEqual(await host.command("k3", "c1", { type: "prompt", message: "next" }), {
      t: "ack",
      key: "k3",
      status: "accepted",
      disposition: "started",
    });
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

test("messages held behind one compaction give up together, not one wait after another", async () => {
  const { host, store, frames } = fakeHost("host-compaction-stuck", { compactionWaitMs: 300 });
  try {
    await host.command("k1", "c1", { type: "prompt", message: "compact forever" });
    await until(() => compacting(frames), "the compaction to start");
    const gaveUp = new Map<string, number>();
    for (const key of ["k2", "k3"]) {
      void host.command(key, "c1", { type: "prompt", message: key }).then(() => gaveUp.set(key, Date.now()));
    }
    await until(() => gaveUp.size === 2, "both to give up");
    assert.equal(store.commandState("k2")?.state, "failed");
    assert.equal(store.commandState("k3")?.state, "failed");
    assert.ok(Math.abs(gaveUp.get("k3")! - gaveUp.get("k2")!) < 150, "the second waited its own full wait after the first");
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

test("only what the person sends from a device counts as their own words", async () => {
  const { host, store } = fakeHost("host-own-message");
  const own: string[] = [];
  host.setHooks({ ownMessage: (_row, message) => own.push(message) });
  const device = {
    deviceId: "d1",
    userId: TEST_USER,
    role: "owner",
    deviceName: "Mac",
    isLocal: true,
    platform: "macos",
    remoteAddress: "",
    connectedAt: 0,
    lastActiveAt: 0,
  } as const;
  try {
    await host.command("k1", "c1", { type: "prompt", message: "from the device" }, device);
    // An assistant's delegation carries the device it came through; a routine or a PR follow-up has none.
    await host.command("k2", "c1", { type: "follow_up", message: "from an assistant" }, device, { kind: "assistant", conversationId: "main_x" });
    await host.command("k3", "c1", { type: "follow_up", message: "from a routine" });
    await host.command("k4", "c1", { type: "abort" }, device);
    assert.deepEqual(own, ["from the device"]);
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

test("after a sign-in change the model list comes from a child started since, not one mid-turn from before", async () => {
  const dir = scratch("host-sign-ins");
  const home = gookoHome({ GOOKO_HOME: dir });
  prepareHome(home);
  const store = testStore(join(dir, "app.sqlite"));
  const modelsFile = join(dir, "models.json");
  writeFileSync(modelsFile, JSON.stringify([{ provider: "old", id: "a" }]));
  const host = new ConversationHost(home, store, {
    model: "test/mock",
    stopTimeoutMs: 300,
    env: { FAKE_AGENT_MODELS_FILE: modelsFile },
    prepare: async (_argv, env) => ({ argv: [process.execPath, FAKE_PI], env }),
  });
  host.create("c1", "assistant", dir, "", TEST_USER);
  host.create(TEST_MAIN, "main", dir, "", TEST_USER);
  try {
    assert.equal((await host.command("k1", "c1", { type: "prompt", message: "hold" })).t, "ack");
    await until(() => host.isRunning("c1"), "the run to start");
    assert.deepEqual(await host.availableModels(), [{ provider: "old", id: "a" }]);
    writeFileSync(modelsFile, JSON.stringify([{ provider: "new", id: "b" }]));
    host.forgetModels();
    // c1 is still in its turn with what it read before: Gooko's main starts and answers instead, and that is kept.
    assert.deepEqual(await host.availableModels(), [{ provider: "new", id: "b" }]);
    writeFileSync(modelsFile, "[]");
    assert.deepEqual(await host.availableModels(), [{ provider: "new", id: "b" }]);
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

/** A host whose main conversation is idle, whose Pi takes a while to list its models, and what a sign-in does to it. */
async function listingHost(name: string, env: Record<string, string>) {
  const dir = scratch(name);
  const home = gookoHome({ GOOKO_HOME: dir });
  prepareHome(home);
  const store = testStore(join(dir, "app.sqlite"));
  const modelsFile = join(dir, "models.json");
  writeFileSync(modelsFile, JSON.stringify([{ provider: "old", id: "a" }]));
  const host = new ConversationHost(home, store, {
    model: "test/mock",
    stopTimeoutMs: 300,
    env: { FAKE_AGENT_MODELS_FILE: modelsFile, ...env },
    prepare: async (_argv, env) => ({ argv: [process.execPath, FAKE_PI], env }),
  });
  host.create(TEST_MAIN, "main", dir, "", TEST_USER);
  // As src/model-auth/live.ts does.
  const signIn = () => {
    writeFileSync(modelsFile, JSON.stringify([{ provider: "new", id: "b" }]));
    host.forgetModels();
    return host.recycle(TEST_MAIN);
  };
  const idle = async () => {
    assert.equal((await host.command("k1", TEST_MAIN, { type: "prompt", message: "hi" })).t, "ack");
    await until(() => host.pgid(TEST_MAIN) !== undefined && !host.isRunning(TEST_MAIN), "the process to be idle");
  };
  return { host, store, signIn, idle };
}
const NEW = [{ provider: "new", id: "b" }];
const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("a sign-in while the models are being listed cuts nobody's answer off, and none gets the list from before it", async () => {
  const { host, store, signIn, idle } = await listingHost("host-models-in-use", { FAKE_AGENT_MODELS_MS: "200" });
  try {
    await idle();
    const pid = host.pgid(TEST_MAIN);
    const first = host.availableModels();
    await later(50);
    await signIn();
    // Asked by another meanwhile, which wants a process started since: not at the first one's cost.
    const second = host.availableModels();
    assert.deepEqual(await Promise.all([first, second]), [NEW, NEW]);
    assert.notEqual(host.pgid(TEST_MAIN), pid);
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

test("a model being set is not cut off by a relaunch another question brings", async () => {
  const { host, store, signIn, idle } = await listingHost("host-set-model-in-use", { FAKE_AGENT_SET_MODEL_MS: "200" });
  try {
    await idle();
    const set = host.setModel(TEST_MAIN, "test/mock");
    await later(50);
    await signIn();
    assert.deepEqual(await host.availableModels(), NEW);
    await set;
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

test("models asked for of a process that was starting as the sign-in came are those of after it", async () => {
  const { host, store, signIn } = await listingHost("host-models-starting", { FAKE_AGENT_STATE_MS: "300" });
  try {
    const first = host.availableModels();
    await until(() => host.pgid(TEST_MAIN) !== undefined, "the process to start");
    await later(150);
    await signIn();
    assert.deepEqual(await Promise.all([first, host.availableModels()]), [NEW, NEW]);
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

test("archiving the conversation whose process lists the models lets it answer first", async () => {
  const { host, store, idle } = await listingHost("host-models-archived", { FAKE_AGENT_MODELS_MS: "200" });
  try {
    await idle();
    const asked = host.availableModels();
    await later(50);
    const pid = host.pgid(TEST_MAIN);
    await host.retire(TEST_MAIN);
    assert.deepEqual(await asked, [{ provider: "old", id: "a" }]);
    assert.notEqual(host.pgid(TEST_MAIN), pid);
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

test("models asked for while the conversation compacts are answered at once, not asked for over and over", async () => {
  const { host, store, signIn } = await listingHost("host-models-compacting", {});
  try {
    assert.equal((await host.command("k1", TEST_MAIN, { type: "prompt", message: "compact forever" })).t, "ack");
    await until(() => host.pgid(TEST_MAIN) !== undefined && !host.isRunning(TEST_MAIN), "the turn to end");
    await later(100);
    await signIn();
    const answer = await Promise.race([host.availableModels(), later(500)]);
    assert.deepEqual(answer, [{ provider: "old", id: "a" }]);
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

test("a sign-in at the very moment the models are asked for does not stop the process before the question", async () => {
  const { host, store, signIn, idle } = await listingHost("host-models-same-moment", { FAKE_AGENT_MODELS_MS: "100" });
  try {
    await idle();
    const asked = host.availableModels();
    await signIn();
    assert.deepEqual(await asked, NEW);
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

test("a model set on a process just started for it is not cut off by another question", async () => {
  const { host, store, signIn } = await listingHost("host-set-model-started", { FAKE_AGENT_SET_MODEL_MS: "200" });
  try {
    const set = host.setModel(TEST_MAIN, "old/a");
    await until(() => store.conversation(TEST_MAIN)?.model === "old/a", "the model to be saved");
    await later(50);
    await signIn();
    assert.deepEqual(await host.availableModels(), NEW);
    await set;
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

/** `s1` to `s6` are Alice's, `b1` and `b2` Bob's. A message "hold" runs until it is stopped. */
function busyHost(name: string, maxProcesses?: number) {
  const dir = scratch(name);
  const home = gookoHome({ GOOKO_HOME: dir });
  prepareHome(home);
  const store = testStore(join(dir, "app.sqlite"));
  const host = new ConversationHost(home, store, {
    model: "test/mock",
    stopTimeoutMs: 300,
    ...(maxProcesses ? { maxProcesses } : {}),
    prepare: async (_argv, env) => ({ argv: [process.execPath, FAKE_PI], env }),
  });
  const bob = store.accounts.createMember("Bob").id;
  for (const id of ["s1", "s2", "s3", "s4", "s5", "s6"]) host.create(id, "session", dir, "", TEST_USER);
  for (const id of ["b1", "b2"]) host.create(id, "session", dir, "", bob);
  const frames: ServerMessage[] = [];
  host.watchConversation("s2", (message) => frames.push(message));
  let sent = 0;
  return {
    host,
    store,
    frames,
    /** As a device sends it. */
    writes: (id: string, message = "hold", key = `k${++sent}`) => {
      const userId = store.conversation(id)!.userId;
      return host.command(key, id, { type: "prompt", message }, { ...device, userId }, { kind: "owner" }, true);
    },
    /** As an assistant hands work out. */
    handsOut: (id: string, message = "hold", key = `k${++sent}`) =>
      host.command(key, id, { type: "prompt", message }, undefined, { kind: "assistant", conversationId: TEST_MAIN }, true, { origin: "assistant:a" }),
    stop: (id: string) => host.command(`k${++sent}`, id, { type: "abort" }),
    running: () => ["s1", "s2", "s3", "s4", "s5", "s6", "b1", "b2"].filter((id) => host.isRunning(id)),
    async [Symbol.asyncDispose]() {
      await host.drainAll(1000);
      store.close();
    },
  };
}

test("all of a person's tasks run at the same time, beside another person's", async () => {
  await using lab = busyHost("host-many");
  const all = ["s1", "s2", "s3", "s4", "s5", "s6", "b1", "b2"];
  const acks = await Promise.all(all.map((id) => (id === "s1" || id === "b1" ? lab.writes(id) : lab.handsOut(id))));
  assert.deepEqual(new Set(acks.map((ack) => ack.t === "ack" && ack.disposition)), new Set(["started"]), "none waited, not for a moment");
  await until(() => lab.running().length === all.length, "all of them to run");
});

test("with no room for one more process a message waits instead of failing, says so, and goes once a turn ends", async () => {
  await using lab = busyHost("host-room-wait", 1);
  const { host, store, frames } = lab;
  await lab.writes("s1");
  await until(() => host.isRunning("s1"), "the first to run");
  assert.deepEqual(await lab.writes("s2", "hold", "waits"), { t: "ack", key: "waits", status: "accepted" });
  assert.equal(store.commandState("waits")?.state, "pending");
  assert.deepEqual(
    handoffFrames(frames)
      .at(-1)
      ?.map((item) => [item.key, item.mode]),
    [["waits", "prompt"]],
  );
  const queued = () => isQueued(nows(frames).at(-1));
  assert.deepEqual([host.pgid("s2"), host.awaitsRoom("s2"), queued()], [undefined, true, true]);
  await lab.stop("s1");
  await until(() => host.isRunning("s2"), "the waiting one to run");
  assert.deepEqual([host.pgid("s1"), host.awaitsRoom("s2"), queued()], [undefined, false, false]);
});

test("what people write goes before work that was handed out, whoever they are and however long that has waited", async () => {
  await using lab = busyHost("host-room-first", 1);
  const { host, store } = lab;
  await lab.writes("s1");
  await until(() => host.isRunning("s1"), "the first to run");
  await lab.handsOut("s2", "hold", "first task");
  await lab.handsOut("s3", "hold", "second task");
  const wake = host.internal("s4", "/wake");
  await lab.writes("b1", "hold", "bob");
  // Written in a task that waits: it goes with what people write, and there it has waited longest.
  await lab.writes("s3", "me too", "alice");
  const order: string[] = [];
  for (const [before, next] of [
    ["s1", "s3"],
    ["s3", "b1"],
    ["b1", "s2"],
  ] as const) {
    await lab.stop(before);
    await until(() => host.isRunning(next), `${next} to run`);
    order.push(...lab.running());
  }
  assert.deepEqual(order, ["s3", "b1", "s2"]);
  await lab.stop("s2");
  assert.equal(await wake, true);
  for (const key of ["first task", "second task", "bob"]) assert.match(store.commandState(key)!.state, /^(sent|delivered)$/, key);
});

test("work that is handed out leaves room for people: they need not wait for one of its turns to end", async () => {
  await using lab = busyHost("host-room-kept", 4);
  const { host } = lab;
  for (const id of ["s1", "s2", "s3", "s4"]) await lab.handsOut(id);
  await until(() => lab.running().length === 2 && host.awaitsRoom("s3") && host.awaitsRoom("s4"), "two to run and two to wait");
  await later(300); // the two that run have nothing more to say that would wake the others
  const at = Date.now();
  await lab.writes("s4", "and this");
  await until(() => host.isRunning("s4"), "the task they wrote in to run");
  assert.ok(Date.now() - at < 3000, "at once, not when the room next looks by itself");
  await lab.writes("b1");
  await until(() => lab.running().length === 4, "what they wrote to run");
  assert.deepEqual(lab.running(), ["s1", "s2", "s4", "b1"]);
});

test("Stop drops a message waiting for room and reports it, so its text is not lost", async () => {
  await using lab = busyHost("host-room-stop", 1);
  const { host, store, frames } = lab;
  await lab.writes("s1");
  await until(() => host.isRunning("s1"), "the first to run");
  await lab.writes("s2", "waiting", "waits");
  await lab.stop("s2");
  await until(() => store.commandState("waits")?.state === "interrupted", "the waiting message to be dropped");
  await until(() => handoffFrames(frames).at(-1)?.length === 0, "the waiting message to leave");
  assert.deepEqual(
    store.unsentMessages("s2").map((m) => m.text),
    ["waiting"],
  );
  assert.deepEqual(lab.running(), ["s1"], "Stop in one session leaves the others alone");
});

test("an assistant's message that waits for room does not reopen what the person finished meanwhile; one the server tidied up goes on", async () => {
  await using lab = busyHost("host-room-finished", 1);
  const { host, store } = lab;
  await lab.writes("s1");
  await until(() => host.isRunning("s1"), "the first to run");
  for (const id of ["s2", "s3"])
    await host.command(`k-${id}`, id, { type: "prompt", message: "one more thing" }, undefined, undefined, true, { origin: "assistant:a", onlyIfOpen: true });
  store.tasks.update("s2", { doneAt: Date.now(), doneBy: "person" });
  store.tasks.update("s3", { doneAt: Date.now(), doneBy: "auto" });
  await lab.stop("s1");
  await until(() => ["sent", "delivered"].includes(store.commandState("k-s3")?.state ?? ""), "the other's message to go");
  assert.equal(store.commandState("k-s2")?.state, "failed");
  assert.equal(host.pgid("s2"), undefined, "nothing was started for it");
});

test("a start that is stopped or fails as it is let in gives its room back", async () => {
  await using lab = busyHost("host-room-given-back", 1);
  const { host } = lab;
  await assert.rejects(host.availableModels(), "there is no main conversation to ask");
  for (let ticks = 0; ticks < 12; ticks++) {
    const sent = lab.writes("s1");
    for (let i = 0; i < ticks; i++) await Promise.resolve();
    await lab.stop("s1");
    await sent;
  }
  await lab.writes("s2");
  await until(() => host.isRunning("s2"), "another to run");
});

test("a task whose folder is there again is shown queued while there is no room for it", async () => {
  await using lab = busyHost("host-room-preparing", 1);
  const { host, store, frames } = lab;
  await lab.writes("s1");
  await until(() => host.isRunning("s1"), "the first to run");
  store.setStatus("s2", "preparing");
  await lab.writes("s2");
  await until(() => host.awaitsRoom("s2"), "it to wait");
  const queued = () => nows(frames).some(isQueued);
  assert.equal(queued(), false);
  store.setStatus("s2", "ready");
  host.listChanged();
  await until(queued, "it to be shown queued");
});

test("archiving drops a message that waits for room, and those behind it go", async () => {
  await using lab = busyHost("host-room-archive", 1);
  const { host, store } = lab;
  await lab.writes("s1");
  await until(() => host.isRunning("s1"), "the first to run");
  await lab.writes("s2", "hold", "archived");
  await lab.writes("s3");
  assert.equal(await host.retire("s2"), true);
  await until(() => store.commandState("archived")?.state === "interrupted", "its message to be dropped");
  await lab.stop("s1");
  await until(() => host.isRunning("s3"), "the next to run");
});

test("a restart gives back what waits for room, and one that is called off leaves the room as it was", async () => {
  await using lab = busyHost("host-room-drain", 1);
  const { host, store } = lab;
  await lab.writes("s1");
  await until(() => host.isRunning("s1"), "the first to run");
  await lab.writes("s2", "waiting", "waits");
  const wake = host.internal("s3", "/wake");
  host.beginDrain();
  await until(() => store.commandState("waits")?.state === "interrupted", "the waiting message to be given back");
  assert.equal(await wake, false);
  assert.deepEqual(
    store.unsentMessages("s2").map((m) => m.text),
    ["waiting"],
  );
  host.beginDrain(false);
  await lab.stop("s1");
  await lab.writes("s2");
  await until(() => host.isRunning("s2"), "it to run when sent again");
});

test("the room is one process for each GB of memory, and never less than eight", () => {
  const gb = 2 ** 30;
  assert.deepEqual(
    [4, 8, 15.6, 32].map((size) => defaultMaxProcesses(size * gb)),
    [8, 8, 16, 32],
  );
});

test("a finished task whose folder was put away: its snapshot says what it is, and its model can be chosen before it is written in again", async () => {
  const modelsFile = join(scratch("host-unlisted-models"), "models.json");
  writeFileSync(modelsFile, JSON.stringify([{ provider: "test", id: "mock" }]));
  const { host, store } = fakeHost("host-unlisted", { env: { FAKE_AGENT_MODELS_FILE: modelsFile } });
  const at = Date.now();
  store.upsertConversation({ id: "s1", kind: "session", cwd: "/tmp/gone", title: "Fix the export", userId: TEST_USER, ownerConversation: TEST_MAIN });
  const infoIn = (id: string) => (host.snapshot(id) as Extract<ServerMessage, { t: "snapshot" }>).info;
  // One the app has in its list needs no telling.
  assert.equal(infoIn("s1"), undefined);
  store.tasks.update("s1", { doneAt: at, doneBy: "person" }, at);
  store.archiveConversation("s1");
  assert.ok(!host.list().some((c) => c.id === "s1"));
  const info = infoIn("s1");
  assert.deepEqual([info?.title, info?.setup, info?.doneAt], ["Fix the export", "archived", at]);
  host.create(TEST_MAIN, "main", "/tmp", "", TEST_USER);
  try {
    await host.setModel("s1", "test/mock", "low");
    assert.deepEqual([store.conversation("s1")?.model, store.conversation("s1")?.status], ["test/mock", "archived"]);
    // A removed assistant's stays as it was left.
    store.archiveConversation("c1");
    await assert.rejects(host.setModel("c1", "test/mock"));
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});
