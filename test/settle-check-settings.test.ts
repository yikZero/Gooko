// The settle check's setting (`settleCheck` in settings.json): off unless written as on, and what a session's bridge is
// answered for `settle_check`, read at each call.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { handleGookoDialog } from "../src/gooko/dialog.ts";
import { saveSettingsRequest } from "../src/gooko/settings-requests.ts";
import { loadSettings } from "../src/settings.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore } from "./helpers.ts";

function setup() {
  const root = scratch("settle-check-settings");
  const home = testHome(root);
  const store = testStore(join(root, "app.sqlite"));
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: root, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  store.upsertConversation({ id: "s1", kind: "session", cwd: root, title: "Fix", userId: TEST_USER, ownerConversation: TEST_MAIN });
  const ctx = {
    home,
    store,
    host: { recycle: async () => undefined, setModel: async () => true, availableModels: async () => [] },
    assistants: () => [],
    modelsReady: () => undefined,
  } as never;
  return { root, home, store, ctx };
}

const client = (userId: string, role: "owner" | "member") =>
  ({ userId, role, deviceId: "d", deviceName: "Mac", isLocal: true, platform: "mac", remoteAddress: "" }) as never;

const write = (root: string, value: unknown) => writeFileSync(join(root, "settings.json"), JSON.stringify(value));

test("settleCheck is off unless enabled is written as true; its model and thinking are kept when valid", () => {
  const { root, home } = setup();
  assert.deepEqual(loadSettings(home).settleCheck, { enabled: false });
  for (const enabled of [undefined, false, "true", 1, null]) {
    write(root, { settleCheck: { enabled } });
    assert.equal(loadSettings(home).settleCheck.enabled, false, String(enabled));
  }
  write(root, { settleCheck: true });
  assert.deepEqual(loadSettings(home).settleCheck, { enabled: false });
  write(root, { settleCheck: { enabled: true, model: "acme/small", thinking: "medium" } });
  assert.deepEqual(loadSettings(home).settleCheck, { enabled: true, model: "acme/small", thinking: "medium" });
  write(root, { settleCheck: { enabled: true, model: "no-provider", thinking: "extreme" } });
  assert.deepEqual(loadSettings(home).settleCheck, { enabled: true });
  // The memory switches stay on unless written as off.
  assert.equal(loadSettings(home).memoryDream.enabled, true);
});

test("a session's bridge is answered settle_check from the settings at each call; other conversations are refused", async () => {
  const { root, home, store, ctx } = setup();
  const ask = (id: string) => handleGookoDialog({ home, store } as never, store.conversation(id)!, "settle_check", {});
  assert.deepEqual(await ask("s1"), { enabled: false });
  write(root, { settleCheck: { enabled: true, thinking: "minimal" } });
  assert.deepEqual(await ask("s1"), { enabled: true, thinking: "minimal" });
  // Its person's own choice comes before the install's, on the install's model.
  await saveSettingsRequest(ctx, { settleCheck: { enabled: false } }, client(TEST_USER, "owner"));
  assert.deepEqual(await ask("s1"), { enabled: false, thinking: "minimal" });
  await assert.rejects(() => ask(TEST_MAIN), /only for/);
});
