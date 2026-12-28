import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { createHandoff } from "../apps/desktop/electron/handoff.ts";
import identity from "../apps/desktop/electron/identity.json" with { type: "json" };
import { createWindowAsks } from "../apps/desktop/electron/window-asks.ts";

function setup({ paired = true } = {}) {
  const state = { paired, viewing: undefined as string | undefined };
  const opened: string[] = [];
  const offers: (string | undefined)[] = [];
  const app = Object.assign(new EventEmitter(), {
    setUserActivity: (type: string, userInfo: { conversationId?: string }) => {
      assert.equal(type, identity.handoffActivity);
      assert.deepEqual(Object.keys(userInfo), ["conversationId"]);
      offers.push(userInfo.conversationId);
    },
    invalidateCurrentActivity: () => offers.push(undefined),
  });
  const window = { webContents: { isLoading: () => false } } as never;
  const asks = createWindowAsks({ paired: () => state.paired, reveal: () => window, toRenderer: (_channel, ...[id]) => void opened.push(String(id)) });
  const handoff = createHandoff({ app, viewing: () => state.viewing, open: asks.openConversation });
  const arrive = (type: string, userInfo: unknown) => {
    let taken = false;
    app.emit("continue-activity", { preventDefault: () => (taken = true) }, type, userInfo);
    return taken;
  };
  return { state, opened, offers, asks, handoff, arrive };
}

test("a conversation handed off to an app that is still starting opens once it has its server, and once only", () => {
  const { state, opened, asks, arrive } = setup({ paired: false });
  assert.equal(arrive(identity.handoffActivity, { conversationId: "main_a" }), true);
  assert.deepEqual(opened, []);
  state.paired = true;
  asks.openAsked();
  asks.openAsked();
  assert.deepEqual(opened, ["main_a"]);
});

test("another app's activity, or one without a usable conversation, opens nothing", () => {
  const { opened, arrive } = setup();
  assert.equal(arrive("com.example.other", { conversationId: "main_a" }), false);
  for (const userInfo of [undefined, null, {}, { conversationId: "" }, { conversationId: 7 }, { conversationId: "x".repeat(201) }]) {
    assert.equal(arrive(identity.handoffActivity, userInfo), false);
  }
  assert.deepEqual(opened, []);
});

test("the iPhone is offered the conversation on screen, and nothing once there is none", () => {
  const { state, offers, handoff } = setup();
  handoff.sync();
  state.viewing = "main_a";
  handoff.sync();
  handoff.sync();
  state.viewing = "session-1";
  handoff.sync();
  state.viewing = undefined;
  handoff.sync();
  assert.deepEqual(offers, ["main_a", "session-1", undefined]);
});
