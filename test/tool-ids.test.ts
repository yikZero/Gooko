// The ids an assistant's tool call names: a wrong one changes nothing and is answered with the right ones.

import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { readAssistant, saveAssistant } from "../src/assistant.ts";
import { handleGookoDialog } from "../src/gooko/dialog.ts";
import { type ScheduleInput, validateScheduleInput } from "../src/routines/scheduler.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore } from "./helpers.ts";

function setup(name: string) {
  const root = scratch(name);
  const home = testHome(root);
  const store = testStore(join(root, "app.sqlite"));
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: root, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  const ctx = {
    home,
    store,
    assistants: () => [],
    saveSchedule: (input: ScheduleInput) => store.upsertSchedule(validateScheduleInput(input)),
    saveAssistant: async (input: Parameters<typeof saveAssistant>[1]) => saveAssistant(home, input).assistant,
  } as unknown as Parameters<typeof handleGookoDialog>[0];
  return { home, store, ctx, call: (method: string, input: unknown) => handleGookoDialog(ctx, store.conversation(TEST_MAIN)!, method, input) };
}

test("a mistyped id of a routine does not make a second one of it", async () => {
  const { store, call } = setup("tool-ids-routine");
  store.upsertSchedule(validateScheduleInput({ userId: TEST_USER, id: "brief", name: "Morning brief", kind: "manual", prompt: "Read the mail." }));
  // The whole routine, as a call that means to change it may give it.
  await assert.rejects(
    call("save_schedule", { id: "brieff", name: "Morning brief", kind: "manual", prompt: "Read the mail and the calendar." }),
    /brief \(Morning brief\)/,
  );
  assert.deepEqual(
    store.listSchedules().map((s) => [s.id, s.prompt]),
    [["brief", "Read the mail."]],
  );
  store.close();
});

test("an assistant is changed by its name too, as messages reach it by name", async () => {
  const { home, store, ctx, call } = setup("tool-ids-assistant");
  const { assistant } = saveAssistant(home, { userId: TEST_USER, name: "Biscuit" });
  Object.assign(ctx, { assistants: () => [assistant] });
  const saved = (await call("save_assistant", { id: "Biscuit", description: "Ops" })) as { created: boolean };
  assert.equal(saved.created, false);
  assert.equal(readAssistant(home, TEST_USER, assistant.id)?.description, "Ops");
  store.close();
});
