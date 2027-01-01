import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { AgentEvent } from "../src/agent/channel.ts";
import { AgentProcess } from "../src/agent/process.ts";
import { fitToolArgs } from "../src/conversation-fit.ts";
import { ConversationHost } from "../src/conversations.ts";
import { gookoHome } from "../src/home.ts";
import type { ServerMessage } from "../src/protocol.ts";
import type { AgentLive } from "../src/shared/live-turn.ts";
import { scratch, TEST_MAIN, TEST_USER, testStore } from "./helpers.ts";
import { endsTurn, TurnLog } from "./turn-reader.ts";

test("the arguments of a step are cut to what an app shows of them", () => {
  const capped = fitToolArgs({ path: "/tmp/a.ts", content: "A".repeat(200_000) }) as { path: string; content: string };
  assert.equal(capped.path, "/tmp/a.ts");
  assert.ok(capped.content.length < 5000);
});

test("ConversationHost.snapshot supports incremental delta catch-up via since cursor", () => {
  const dir = scratch("delta-subscribe");
  const home = gookoHome({ GOOKO_HOME: dir });
  const store = testStore(`${dir}/app.sqlite`);
  after(() => store.close());
  store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "c1", kind: "main", cwd: dir, title: "Main" });
  store.appendEntries("c1", [
    { id: "e1", type: "message", message: { role: "user", content: "one" } } as { id: string },
    { id: "e2", type: "message", message: { role: "assistant", content: [{ type: "text", text: "two" }] } } as { id: string },
  ]);
  const host = new ConversationHost(home, store, { model: "test/mock" });

  // Matching cursor with 0 new entries returns an empty delta snapshot
  const upToDate = host.snapshot("c1", { seq: 2, entryId: "e2" }) as Extract<ServerMessage, { t: "snapshot" }>;
  assert.equal(upToDate.delta, true);
  assert.equal(upToDate.baseSeq, 2);
  assert.equal(upToDate.entries.length, 0);
  assert.equal(upToDate.total, 2);

  // Appending 1 new entry returns only seq 3 in the delta snapshot
  store.appendEntries("c1", [{ id: "e3", type: "message", message: { role: "user", content: "three" } } as { id: string }]);
  const oneNew = host.snapshot("c1", { seq: 2, entryId: "e2" }) as Extract<ServerMessage, { t: "snapshot" }>;
  assert.equal(oneNew.delta, true);
  assert.equal(oneNew.baseSeq, 2);
  assert.deepEqual(
    oneNew.entries.map((e) => e.seq),
    [3],
  );

  // Mismatched entryId falls back cleanly to a full snapshot
  const fallback = host.snapshot("c1", { seq: 2, entryId: "wrong-id" }) as Extract<ServerMessage, { t: "snapshot" }>;
  assert.equal(fallback.delta, undefined);
  assert.deepEqual(
    fallback.entries.map((e) => e.seq),
    [1, 2, 3],
  );
});

test("Pi retry and extension failure reach live subscribers and survive a delta or full reconnect", async (t) => {
  const dir = scratch("pi-status");
  const store = testStore(`${dir}/app.sqlite`);
  t.after(() => store.close());
  store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "c1", kind: "main", cwd: dir, title: "Main" });
  store.appendEntries("c1", [{ id: "pi-entry" }]);
  const host = new ConversationHost(gookoHome({ GOOKO_HOME: dir }), store, { model: "test/mock" });
  let said = 0;
  let emit!: (event: AgentEvent) => void;
  t.mock.method(AgentProcess.prototype, "onEvent", (listener: typeof emit) => {
    emit = listener;
    return () => {};
  });
  t.mock.method(AgentProcess.prototype, "start", async () => ({ isStreaming: false, waiting: [] }));
  t.mock.getter(AgentProcess.prototype, "running", () => true);
  t.mock.method(AgentProcess.prototype, "call", async (command: { type: string; since?: string }) => {
    if (command.type === "get_entries") {
      assert.equal(command.since, "pi-entry");
      return { entries: [], said, upTo: "pi-entry" };
    }
    return {};
  });
  await host.internal("c1", "/test");

  const seen = new TurnLog();
  const unsubscribe = host.subscribe("c1", (message) => seen.take(message));
  const says = (live: AgentLive) => emit({ type: "turn_state", run: 1, n: ++said, ops: [["r", live as never]], upTo: "pi-entry" });
  const retry = { attempt: 1, of: 3, until: 2000, error: "Service unavailable" };
  says({ run: 1, at: "answering", retry });
  emit({ type: "agent_start" });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.partialDeepStrictEqual(seen.view.turn?.now, { is: "retrying", ...retry });
  emit({ type: "extension_error", extensionPath: "/plugins/example.ts", event: "agent_start", error: "Extension failed" });
  await new Promise<void>((resolve) => setImmediate(resolve));
  const notice = seen.view.entries.at(-1)!;
  assert.match(notice.id, /^gooko:extension-error:/);
  unsubscribe();

  const snapshot = (since?: { seq: number; entryId: string }) => {
    const message = host.snapshot("c1", since);
    assert.equal(message.t, "snapshot");
    return message;
  };
  const delta = snapshot({ seq: 1, entryId: "pi-entry" });
  assert.equal(delta.delta, true);
  assert.partialDeepStrictEqual(delta.turn?.now, { is: "retrying", ...retry });
  assert.deepEqual(delta.entries, [notice]);
  const full = snapshot();
  assert.partialDeepStrictEqual(full.turn?.now, { is: "retrying", ...retry });
  assert.deepEqual(full.entries.at(-1), notice);
  assert.equal(store.lastPiEntryId("c1"), "pi-entry");

  says({ run: 1, at: "answering" });
  assert.equal(snapshot().turn?.now.is, "thinking");
  says({ run: 1, at: "answering", retry: { ...retry, attempt: 2 } });
  emit({ type: "agent_settled", aborted: true });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(snapshot().turn, undefined);
  assert.deepEqual(snapshot().entries.at(-1), notice);
});

test("a turn_end extension warning follows the reply when its projection sync is still in flight", { timeout: 5000 }, async (t) => {
  const dir = scratch("pi-status-order");
  const store = testStore(`${dir}/app.sqlite`);
  t.after(() => store.close());
  store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "c1", kind: "main", cwd: dir, title: "Main" });
  const host = new ConversationHost(gookoHome({ GOOKO_HOME: dir }), store, { model: "test/mock" });
  const reply = { id: "reply", type: "message", message: { role: "assistant", content: [{ type: "text", text: "Reply" }] } };
  const enteredSync = Promise.withResolvers<void>();
  const finishSync = Promise.withResolvers<void>();
  let hasReply = false;
  let emit!: (event: AgentEvent) => void;
  t.mock.method(AgentProcess.prototype, "onEvent", (listener: typeof emit) => {
    emit = listener;
    return () => {};
  });
  t.mock.method(AgentProcess.prototype, "start", async () => ({ isStreaming: false, waiting: [] }));
  t.mock.getter(AgentProcess.prototype, "running", () => true);
  t.mock.method(AgentProcess.prototype, "call", async (command: { type: string; since?: string }) => {
    if (command.type !== "get_entries") return {};
    if (!hasReply || command.since === reply.id) return { entries: [] };
    enteredSync.resolve();
    await finishSync.promise;
    return { entries: [reply] };
  });
  await host.internal("c1", "/test");

  const liveEntries: { kind: string; id: string }[] = [];
  const settledState = Promise.withResolvers<void>();
  const unsubscribe = host.subscribe("c1", (message) => {
    if (message.t === "turn") liveEntries.push(...(message.entries ?? []));
    if (endsTurn(message)) settledState.resolve();
  });
  emit({ type: "agent_start" });
  hasReply = true;
  emit({ type: "message_end", message: reply.message } as AgentEvent);
  await enteredSync.promise;
  emit({ type: "extension_error", extensionPath: "/plugins/example.ts", event: "turn_end", error: "Hook failed" });
  emit({ type: "agent_settled", aborted: false });
  finishSync.resolve();
  await settledState.promise;
  unsubscribe();

  const snapshot = host.snapshot("c1");
  assert.equal(snapshot.t, "snapshot");
  assert.deepEqual(snapshot.entries, liveEntries);
  assert.deepEqual(
    liveEntries.map((entry) => entry.kind),
    ["assistant", "notice"],
  );
});

test("a burst of identical extension errors produces one notice per Pi turn", async (t) => {
  const dir = scratch("pi-status-dedupe");
  const store = testStore(`${dir}/app.sqlite`);
  t.after(() => store.close());
  store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "c1", kind: "main", cwd: dir, title: "Main" });
  const host = new ConversationHost(gookoHome({ GOOKO_HOME: dir }), store, { model: "test/mock" });
  let emit!: (event: AgentEvent) => void;
  t.mock.method(AgentProcess.prototype, "onEvent", (listener: typeof emit) => {
    emit = listener;
    return () => {};
  });
  t.mock.method(AgentProcess.prototype, "start", async () => ({ isStreaming: false, waiting: [] }));
  t.mock.getter(AgentProcess.prototype, "running", () => true);
  t.mock.method(AgentProcess.prototype, "call", async () => ({ entries: [] }));
  await host.internal("c1", "/test");

  const liveEntries: unknown[] = [];
  const unsubscribe = host.subscribe("c1", (message) => {
    if (message.t === "turn") liveEntries.push(...(message.entries ?? []));
  });
  const warning = { type: "extension_error", extensionPath: "/plugins/example.ts", event: "message_update", error: "Hook failed" } as const;
  emit({ type: "agent_start" });
  for (let i = 0; i < 300; i++) emit({ ...warning });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(liveEntries.length, 1);
  assert.equal(store.lastSeq("c1"), 1);

  emit({ ...warning, extensionPath: "/plugins/other.ts" });
  emit({ ...warning, event: "message_end" });
  emit({ ...warning, error: "Different failure" });
  emit({ type: "turn_end", message: { role: "assistant", content: [] }, toolResults: [] } as unknown as AgentEvent);
  emit({ type: "turn_start" });
  emit(warning);
  emit(warning);
  emit({ type: "agent_settled", aborted: true });
  emit({ type: "agent_start" });
  emit(warning);
  await new Promise<void>((resolve) => setImmediate(resolve));
  unsubscribe();

  assert.equal(liveEntries.length, 6);
  const snapshot = host.snapshot("c1");
  assert.equal(snapshot.t, "snapshot");
  assert.deepEqual(snapshot.entries, liveEntries);
});
