// The iPhone's dictation as the app asks for it: whose words it gets, and a person's corrections.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { dictationAnswers } from "../src/dictation/requests.ts";
import { keepMemoryWords } from "../src/dictation/words.ts";
import { answer } from "../src/gooko/answers.ts";
import { mainOf } from "../src/people.ts";
import type { MethodsIn } from "../src/shared/methods.ts";
import type { DictationCorrection } from "../src/shared/rpc-results.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore, zhError } from "./helpers.ts";

function setup() {
  const root = scratch("dictation");
  const home = testHome(root);
  const store = testStore(join(root, "app.sqlite"));
  const bob = store.accounts.createMember("Bob").id;
  for (const userId of [TEST_USER, bob])
    store.upsertConversation({ id: mainOf(userId), kind: "main", cwd: root, title: "Gooko", userId, ownerConversation: mainOf(userId) });
  const assistants = () => [
    { userId: TEST_USER, name: "小研" },
    { userId: bob, name: "Bobs Helper" },
  ];
  const ctx = { home, store, assistants, tasks: { list: (userId: string) => (userId === TEST_USER ? [{ title: "Move billing to Stripe" }] : []) } } as never;
  const ask = <M extends MethodsIn<"dictation">>(userId: string, method: M, params: Record<string, unknown> = {}) =>
    answer(dictationAnswers, ctx, method, { params, key: "k", client: { userId } as never });
  return { store, bob, ask };
}

test("a person's words are of their own assistants, tasks, memory and conversation, and nobody else's", async () => {
  const { store, bob, ask } = setup();
  keepMemoryWords(store, TEST_MAIN, "Words: 李雷");
  keepMemoryWords(store, mainOf(bob), "Words: Bobs Secret");
  const at = (seq: number, role: string, text: string) => ({
    type: "message",
    id: `e${seq}`,
    timestamp: new Date().toISOString(),
    message: { role, content: [{ type: "text", text }] },
  });
  store.appendEntries(TEST_MAIN, [at(1, "user", "帮我看下 Grafana"), at(2, "assistant", "Loki 里没有日志")] as never);

  const { words } = await ask(TEST_USER, "dictation.get", { conversationId: TEST_MAIN });
  for (const word of ["小研", "Stripe", "李雷", "Grafana", "Loki"]) assert.ok(words.includes(word), `${word} in ${words}`);
  assert.ok(!words.some((word) => /Bob/.test(word)), `${words}`);
  // Outside a conversation there is nothing said to go by.
  assert.ok(!(await ask(TEST_USER, "dictation.get")).words.includes("Grafana"));
});

test("a correction replaces the one for the same word, is listened for, and is the person's own", async () => {
  const { bob, ask } = setup();
  const pairs = (list: readonly DictationCorrection[]) => list.map((one) => `${one.heard}>${one.meant}`);
  await ask(TEST_USER, "dictation.corrections.save", { heard: "购酷", meant: "Goku" });
  await ask(TEST_USER, "dictation.corrections.save", { heard: "cloud code", meant: "Claude Code" });
  const saved = await ask(TEST_USER, "dictation.corrections.save", { heard: " 购酷 ", meant: "Gooko" });
  assert.deepEqual(pairs(saved.corrections), ["购酷>Gooko", "cloud code>Claude Code"]);
  assert.ok((await ask(TEST_USER, "dictation.get")).words.includes("Claude Code"));
  assert.deepEqual((await ask(bob, "dictation.get")).corrections, []);
  const left = await ask(TEST_USER, "dictation.corrections.delete", { heard: "Cloud Code" });
  assert.deepEqual(pairs(left.corrections), ["购酷>Gooko"]);
  assert.throws(() => ask(TEST_USER, "dictation.corrections.save", { heard: "Gooko", meant: "Gooko" }), zhError(/请填写/));
});
