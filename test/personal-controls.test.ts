// The browser and the computer, which the owner allows for everyone and a member may turn off for themselves
// (`automation.update`): who is refused at a call, what a new conversation starts with, and which start again.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { handleGookoDialog } from "../src/gooko/dialog.ts";
import { settingsAnswers } from "../src/gooko/settings-requests.ts";
import { mainOf } from "../src/people.ts";
import { loadSettings } from "../src/settings.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore } from "./helpers.ts";

test("a member turns the browser off for themselves only, and cannot turn on what the owner turned off", async () => {
  const root = scratch("personal-controls");
  const home = testHome(root);
  const store = testStore(join(root, "app.sqlite"));
  const bob = store.accounts.createMember("Bob");
  const mains = { [TEST_USER]: TEST_MAIN, [bob.id]: mainOf(bob.id) };
  for (const [userId, id] of Object.entries(mains)) store.upsertConversation({ id, kind: "main", cwd: root, title: "Gooko", userId, ownerConversation: id });

  const recycled: string[] = [];
  const host = { list: () => Object.values(mains).map((id) => ({ id, running: false })), recycle: async (id: string) => void recycled.push(id) };
  const save = (userId: string, role: "owner" | "member", params: Record<string, unknown>) => {
    const ctx = { home, store, host, automationStatus: async () => ({}) } as never;
    const answers = settingsAnswers(ctx, { client: { userId, role } } as never);
    return answers["automation.update"]({ params } as never);
  };
  const browser = { listTools: async () => ({ ok: true }) };
  const works = async (userId: string) => {
    const answer = await handleGookoDialog({ home, store, browser } as never, store.conversation(mains[userId]!)!, "browser_list_tools", {});
    return (answer as { ok: boolean }).ok;
  };
  const working = async () => [await works(TEST_USER), await works(bob.id)];

  assert.deepEqual(await working(), [true, true]);
  await save(bob.id, "member", { browserControl: { enabled: false } });
  assert.deepEqual(await working(), [true, false]);
  assert.deepEqual(recycled, [mains[bob.id]], "only their own conversations start again");
  assert.equal(loadSettings(home).browserControl.enabled, true, "the owner's setting is not touched");
  await save(bob.id, "member", { browserControl: { enabled: true } });
  assert.deepEqual(await working(), [true, true]);

  await save(TEST_USER, "owner", { browserControl: { enabled: false } });
  await save(bob.id, "member", { browserControl: { enabled: true } });
  assert.deepEqual(await working(), [false, false]);
  store.close();
});
