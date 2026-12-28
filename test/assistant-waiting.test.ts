// An assistant's row in the apps' lists: the mark that it goes no further until its person answers.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { ConversationHost } from "../src/conversations.ts";
import { Gooko } from "../src/gooko.ts";
import { drain, shutDown } from "../src/shut-down.ts";
import { scratch, TEST_MAIN, testHome, testStore } from "./helpers.ts";

test("an assistant with an open question is marked as needing its person, also to a server that has just started, and no longer once that is answered", async () => {
  const root = scratch("assistant-waiting");
  const home = testHome(root);
  const store = testStore(join(root, "app.sqlite"));
  const start = () => {
    const host = new ConversationHost(home, store, { model: "test/mock" });
    return { host, gooko: new Gooko(home, store, host, { scheduler: false, autoGreet: false }) };
  };
  const row = (host: ConversationHost) => host.list().find((one) => one.id === TEST_MAIN);
  let { host, gooko } = start();
  let told = 0;
  host.watchList(() => told++);
  assert.equal(row(host)?.mark, undefined);

  const question = { id: "ask-1:0", callId: "ask-1", index: 0, question: "Which one?", kind: "decision" as const, multiSelect: false, options: [] };
  store.attention.open({ id: "ask-1", conversationId: TEST_MAIN, kind: "question", payload: { callId: "ask-1", questions: [question] } });
  assert.equal(row(host)?.mark, "needs");
  assert.equal(told > 0, true, "the apps are told");
  await drain({ host, gooko }, 20_000);

  ({ host, gooko } = start());
  assert.equal(row(host)?.mark, "needs");
  store.attention.resolve("ask-1", "answered", "k1");
  assert.equal(row(host)?.mark, undefined);
  await shutDown({ host, gooko, store }, 20_000);
});
