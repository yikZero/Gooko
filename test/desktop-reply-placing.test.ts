// What was written on a notification and not sent, on its way into its conversation's input box
// (apps/desktop/src/replyPlacing.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { UnsentReply } from "../apps/desktop/electron/notification-replies.ts";
import type { ConnectionStatus } from "../apps/desktop/src/clientTypes.ts";
import { createDraftStore } from "../apps/desktop/src/drafts.ts";
import { createReplyPlacing } from "../apps/desktop/src/replyPlacing.ts";

const settle = () => new Promise((resolve) => setImmediate(resolve));

function setup(kept: UnsentReply[]) {
  const drafts = createDraftStore({ storage: null, attachWindowListeners: false, now: () => 1_000 });
  const listeners = new Set<() => void>();
  const client = {
    status: "connecting" as ConnectionStatus,
    onChange(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  let told = 0;
  let arrived = () => {};
  const placing = createReplyPlacing({
    client,
    drafts,
    bridge: {
      unsentReplies: async () => [...kept],
      repliesPlaced: (keys) => void kept.splice(0, kept.length, ...kept.filter(({ key }) => !keys.includes(key))),
      onUnsentReplies(listener) {
        arrived = listener;
        return () => {};
      },
    },
    onNoRoom: () => told++,
  });
  const status = (next: ConnectionStatus) => {
    client.status = next;
    for (const listener of listeners) listener();
  };
  const snapshot = (text: string, updatedAt: number) => {
    drafts.applyRemoteSnapshot({ c1: { text, updatedAt } });
    placing.draftsCame();
  };
  return { drafts, kept, status, snapshot, arrived: () => arrived(), told: () => told };
}

test("a reply goes behind the draft another device wrote since, at the start and after a lost connection", async () => {
  const { drafts, kept, status, snapshot, arrived } = setup([{ key: "k1", conversationId: "c1", text: "Go on" }]);
  await settle();
  assert.equal(drafts.getText("c1"), "", "the server's draft is not known yet");
  status("connected");
  snapshot("From the phone", 500);
  await settle();
  assert.deepEqual([drafts.getText("c1"), kept], ["From the phone\n\nGo on", []]);

  status("offline");
  kept.push({ key: "k2", conversationId: "c1", text: "And the tests" });
  arrived();
  await settle();
  assert.equal(kept.length, 1);
  status("connected");
  snapshot("Written on the phone meanwhile", 2_000);
  await settle();
  assert.deepEqual([drafts.getText("c1"), kept], ["Written on the phone meanwhile\n\nAnd the tests", []]);
});

test("a reply the input box has no room for is kept, its person is told once, and it goes in when there is room", async () => {
  const { drafts, kept, status, snapshot, told } = setup([{ key: "k1", conversationId: "c1", text: "Go on" }]);
  status("connected");
  snapshot("x".repeat(64 * 1024), 500);
  await settle();
  drafts.setText("c1", "y".repeat(64 * 1024));
  await settle();
  assert.deepEqual([kept.length, told()], [1, 1]);
  drafts.setText("c1", "");
  await settle();
  assert.deepEqual([drafts.getText("c1"), kept], ["Go on", []]);
});
