// What each person sets for themselves, the switches of what Gooko does unasked and the reply language, through
// `settings.update` and back in the snapshot `settings.get` returns.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { authorize } from "../src/access.ts";
import { saveSettingsRequest, settingsSnapshot } from "../src/gooko/settings-requests.ts";
import { mainOf } from "../src/people.ts";
import { replyLanguageOf } from "../src/reply-language.ts";
import { loadPersonSettings, loadSettings, PERSONAL_SWITCHES, settingsFor } from "../src/settings.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore, zhError } from "./helpers.ts";

function setup() {
  const root = scratch("memory-reply-settings");
  const home = testHome(root);
  const store = testStore(join(root, "app.sqlite"));
  const bob = store.accounts.createMember("Bob");
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: root, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  store.upsertConversation({ id: mainOf(bob.id), kind: "main", cwd: root, title: "Gooko", userId: bob.id, ownerConversation: mainOf(bob.id) });
  const ctx = {
    home,
    store,
    host: { recycle: async () => undefined, setModel: async () => true, availableModels: async () => [] },
    assistants: () => [],
    modelsReady: () => undefined,
  } as never;
  return { root, home, store, bob, ctx };
}

const client = (userId: string, role: "owner" | "member") =>
  ({ userId, role, deviceId: "d", deviceName: "Mac", isLocal: true, platform: "mac", remoteAddress: "" }) as never;

test("anyone may save the switches of what Gooko does unasked, and not the model it runs on", async () => {
  const { home, store, bob, ctx } = setup();
  for (const key of PERSONAL_SWITCHES) {
    authorize(store, home.root, { userId: bob.id, role: "member" }, "settings.update", { [key]: { enabled: false } });
    const refused = zhError(/只能设置 \{ enabled: true 或 false \}/);
    for (const value of [{ enabled: "no" }, {}, { enabled: true, model: "b/other" }])
      await assert.rejects(() => saveSettingsRequest(ctx, { [key]: value }, client(bob.id, "member")), refused);
    await assert.rejects(() => saveSettingsRequest(ctx, { [key]: true }, client(bob.id, "member")), /must be a object/);
  }
  assert.deepEqual(loadPersonSettings(home, bob.id).switches, {}, "a refused save changes nothing");
});

test("each person's switches are their own; who never chose has the install's, whose file and models stay as written", async () => {
  const { root, home, store, ctx, bob } = setup();
  const written = JSON.stringify({ memoryCapture: { model: "a/cheap", thinking: "low", note: "kept" }, memoryDream: { enabled: false, model: "a/dream" } });
  writeFileSync(join(root, "settings.json"), written);
  const carol = store.accounts.createMember("Carol");
  const seen = (id: string) => {
    const { settings } = settingsSnapshot(home, store, id, { devices: [] });
    return PERSONAL_SWITCHES.filter((key) => settings[key].enabled);
  };

  await saveSettingsRequest(ctx, { memoryCapture: { enabled: false }, settleCheck: { enabled: true } }, client(TEST_USER, "owner"));
  await saveSettingsRequest(ctx, { memoryDream: { enabled: true } }, client(bob.id, "member"));
  await saveSettingsRequest(ctx, { memoryRecall: { enabled: false } }, client(bob.id, "member"));
  assert.deepEqual(seen(TEST_USER), ["memoryRecall", "settleCheck", "suggestions"]);
  assert.deepEqual(seen(bob.id), ["memoryCapture", "memoryDream", "suggestions"], "one saved later leaves the one before");
  assert.deepEqual(seen(carol.id), ["memoryCapture", "memoryRecall", "suggestions"]);

  assert.deepEqual(settingsFor(home, TEST_USER).memoryCapture, { enabled: false, model: "a/cheap", thinking: "low" });
  assert.deepEqual(settingsFor(home, bob.id).memoryDream, { enabled: true, model: "a/dream" });
  assert.equal(readFileSync(join(root, "settings.json"), "utf8"), written);

  await saveSettingsRequest(ctx, { memoryCapture: { enabled: true }, settleCheck: { enabled: false } }, client(TEST_USER, "owner"));
  assert.deepEqual(seen(TEST_USER), ["memoryCapture", "memoryRecall", "suggestions"]);
});

test("the settings snapshot carries each person's own reply language", async () => {
  const { home, store, ctx, bob } = setup();
  assert.equal("replyLanguage" in settingsSnapshot(home, store, bob.id, { devices: [] }), false, "automatic: nothing stored, nothing sent");
  await saveSettingsRequest(ctx, { replyLanguage: "Simplified Chinese" }, client(bob.id, "member"));
  assert.equal(settingsSnapshot(home, store, bob.id, { devices: [] }).replyLanguage, "Simplified Chinese");
  assert.equal("replyLanguage" in settingsSnapshot(home, store, TEST_USER, { devices: [] }), false);
});

test("a person saves only their own reply language; empty or null goes back to the one they write in", async () => {
  const { home, store, ctx, bob } = setup();
  // A member may save it (with their other personal settings), not only the owner.
  authorize(store, home.root, { userId: bob.id, role: "member" }, "settings.update", { replyLanguage: "German", userContext: "x" });

  await saveSettingsRequest(ctx, { replyLanguage: "  Simplified   Chinese " }, client(bob.id, "member"));
  assert.equal(loadPersonSettings(home, bob.id).replyLanguage, "Simplified Chinese", "one line, as the assistant's tool saves it");
  assert.equal(replyLanguageOf(home, store, bob.id), "Simplified Chinese");
  assert.equal(loadPersonSettings(home, TEST_USER).replyLanguage, undefined, "nobody else's changes");

  await saveSettingsRequest(ctx, { replyLanguage: "Japanese" }, client(TEST_USER, "owner"));
  assert.equal(loadPersonSettings(home, TEST_USER).replyLanguage, "Japanese", "the owner's is their own too");
  assert.equal(JSON.stringify(loadSettings(home)).includes("Japanese"), false, "not in the instance's settings");
  assert.equal(loadPersonSettings(home, bob.id).replyLanguage, "Simplified Chinese");

  await saveSettingsRequest(ctx, { replyLanguage: "" }, client(bob.id, "member"));
  assert.equal(loadPersonSettings(home, bob.id).replyLanguage, undefined);
  await saveSettingsRequest(ctx, { replyLanguage: null }, client(TEST_USER, "owner"));
  assert.equal(loadPersonSettings(home, TEST_USER).replyLanguage, undefined);

  await assert.rejects(() => saveSettingsRequest(ctx, { replyLanguage: 3 }, client(bob.id, "member")), /replyLanguage must be a string/);
  // Left out: left as it is.
  await saveSettingsRequest(ctx, { replyLanguage: "French" }, client(bob.id, "member"));
  await saveSettingsRequest(ctx, { routinesPaused: false }, client(bob.id, "member"));
  assert.equal(loadPersonSettings(home, bob.id).replyLanguage, "French");
});
