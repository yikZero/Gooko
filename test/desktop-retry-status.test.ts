import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClientMessage } from "../src/protocol.ts";
import type { LiveTurn } from "../src/shared/live-turn.ts";
import { fakeClient } from "./fake-desktop.ts";

test("what the turn is at comes again with the connection, and goes on from there", async (ctx) => {
  const sent: ClientMessage[] = [];
  const { client, bridge } = await fakeClient(ctx, (message) => sent.push(message));
  ctx.after(client.subscribe("main"));
  bridge.onStatus("connected");
  const turn: LiveTurn = { id: "prompt", clock: { since: 1 }, now: { is: "thinking", since: 1 }, steps: {} };
  const snapshot = {
    t: "snapshot",
    conversation: "main",
    epoch: 1,
    seq: 1,
    entries: [{ seq: 1, id: "prompt", kind: "user", text: "hi" }],
    total: 1,
    draft: { parts: [] },
    unsent: [],
    state: { running: true, streaming: true },
    turn,
  } as const;
  bridge.onMessage(snapshot);
  bridge.onStatus("offline");
  assert.deepEqual(client.view("main").turn, turn, "what was shown stays while there is no connection");
  bridge.onStatus("connected");
  assert.deepEqual(sent.at(-1), { t: "subscribe", conversation: "main", turn: true, since: { seq: 1, entryId: "prompt" } });

  const retrying = { is: "retrying", attempt: 2, of: 3, until: 4000, error: "Service unavailable", since: 2 } as const;
  const warning = { seq: 2, id: "extension", kind: "notice", notice: { kind: "extension_error", body: "Hook failed" } } as const;
  bridge.onMessage({ ...snapshot, seq: 3, delta: true, baseSeq: 1, entries: [warning], total: 2, turn: { ...turn, now: retrying } });
  assert.deepEqual(client.view("main").turn?.now, retrying);
  assert.deepEqual(client.view("main").entries.at(-1), warning);

  bridge.onMessage({ t: "turn", conversation: "main", epoch: 1, seq: 4, now: 3, ops: [["s", ["now"], { is: "thinking", since: 3 }]] });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(client.view("main").turn?.now.is, "thinking");
  assert.deepEqual(client.view("main").entries.at(-1), warning);
});
