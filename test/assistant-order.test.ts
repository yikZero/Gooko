// The order a person puts their Gooko and assistants in (`assistants.reorder`), as the list of conversations says it.
import assert from "node:assert/strict";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { errorCode } from "../src/client-errors.ts";
import { ConversationHost } from "../src/conversations.ts";
import { Gooko } from "../src/gooko.ts";
import { mainOf } from "../src/people.ts";
import type { AssistantInfo, ClientContext, RequestMethod } from "../src/protocol.ts";
import { shutDown } from "../src/shut-down.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore } from "./helpers.ts";

function household(t: TestContext) {
  const root = scratch("assistant-order");
  const home = testHome(root);
  const store = testStore(join(root, "app.sqlite"));
  const bob = store.accounts.createMember("Bob").id;
  for (const userId of [TEST_USER, bob]) {
    store.upsertConversation({ id: mainOf(userId), kind: "main", cwd: root, title: "Gooko", userId, ownerConversation: mainOf(userId) });
  }
  const host = new ConversationHost(home, store, { model: "test/mock" });
  const gooko = new Gooko(home, store, host, { scheduler: false, autoGreet: false });
  t.after(() => shutDown({ host, gooko, store }, 20_000));

  const ask = (userId: string, method: RequestMethod, params: Record<string, unknown>) =>
    gooko.handle(method, params, crypto.randomUUID(), { userId, role: "member", language: "en", deviceId: `d-${userId}` } as ClientContext);
  // Each a moment after the one before: which is the newest is known by when it was made.
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const create = async (userId: string, name: string) => {
    t.mock.timers.tick(1000);
    return ((await ask(userId, "assistants.save", { name })) as { assistant: AssistantInfo }).assistant;
  };
  const places = (userId: string) => host.list().filter((c) => c.userId === userId && c.place !== undefined);
  /** As an app lists them: by their place. */
  const listed = (userId: string) =>
    places(userId)
      .sort((a, b) => a.place! - b.place!)
      .map((c) => c.title);
  return { bob, ask, create, places, listed };
}

test("the order is kept, a new assistant comes last and a deleted one is gone from it", async (t) => {
  const { ask, create, places, listed } = household(t);
  const [oki, moko] = [await create(TEST_USER, "Oki"), await create(TEST_USER, "Moko")];
  assert.deepEqual(places(TEST_USER), [], "nobody moved one yet: the apps list them as they always did");

  await ask(TEST_USER, "assistants.reorder", { conversationIds: [moko.conversationId, TEST_MAIN, oki.conversationId] });
  assert.deepEqual(listed(TEST_USER), ["Moko", "Gooko", "Oki"]);

  await create(TEST_USER, "Pip");
  await create(TEST_USER, "Ada");
  assert.deepEqual(listed(TEST_USER), ["Moko", "Gooko", "Oki", "Pip", "Ada"]);

  await ask(TEST_USER, "assistants.delete", { id: moko.id });
  assert.deepEqual(listed(TEST_USER), ["Gooko", "Oki", "Pip", "Ada"]);

  // Moved on a device that has not heard yet that one was deleted.
  await ask(TEST_USER, "assistants.reorder", { conversationIds: [oki.conversationId, moko.conversationId, TEST_MAIN] });
  assert.deepEqual(listed(TEST_USER), ["Oki", "Gooko", "Pip", "Ada"]);
});

test("each person has an order of their own, and only of their own assistants", async (t) => {
  const { bob, ask, create, places, listed } = household(t);
  const [oki, bobs] = [await create(TEST_USER, "Oki"), await create(bob, "Biscuit")];
  await ask(TEST_USER, "assistants.reorder", { conversationIds: [oki.conversationId, bobs.conversationId, TEST_MAIN] });
  assert.deepEqual(listed(TEST_USER), ["Oki", "Gooko"]);
  assert.deepEqual(places(bob), [], "his list is as it was");

  await ask(bob, "assistants.reorder", { conversationIds: [mainOf(bob), bobs.conversationId] });
  assert.deepEqual(listed(bob), ["Gooko", "Biscuit"]);
  assert.deepEqual(listed(TEST_USER), ["Oki", "Gooko"]);
  await assert.rejects(
    ask(bob, "assistants.reorder", { conversationIds: [oki.conversationId] }) as Promise<unknown>,
    (error) => errorCode(error) === "not_found",
  );
});
