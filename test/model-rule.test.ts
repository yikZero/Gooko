// Which model runs for whom (the rule: src/settings.ts), asked and answered as the apps do.

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { authorize } from "../src/access.ts";
import { ConversationHost } from "../src/conversations.ts";
import { Gooko } from "../src/gooko.ts";
import { mainOf } from "../src/people.ts";
import type { AssistantInfo, ClientContext, RequestMethod } from "../src/protocol.ts";
import { routineModel } from "../src/routines/run.ts";
import { loadPersonSettings, mainUses, savePersonSettings } from "../src/settings.ts";
import type { SettingsSnapshot } from "../src/shared/rpc-results.ts";
import { shutDown } from "../src/shut-down.ts";
import { scratch, TEST_USER, testHome, testStore, until, zhError } from "./helpers.ts";

type Home = ReturnType<typeof testHome>;
const signInTo = (home: Home, ...providers: string[]) => {
  mkdirSync(home.piDir, { recursive: true });
  writeFileSync(join(home.piDir, "auth.json"), JSON.stringify(Object.fromEntries(providers.map((p) => [p, {}]))));
};

/** An install with models of two providers on, one more off, and Bob, a member; `settings`: what its file says besides. */
function install(t: TestContext, settings: Record<string, unknown> = {}, ownersDefaults?: Record<string, string>) {
  const root = scratch("model-rule");
  const home = testHome(root);
  if (ownersDefaults) savePersonSettings(home, TEST_USER, { defaults: ownersDefaults });
  const file = join(root, "settings.json");
  const written = { model: "a/one", assistantModel: "a/one", models: ["a/one", "a/two", "b/two"], ...settings };
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), ...written }));
  signInTo(home, "a", "b", "c");
  const store = testStore(join(root, "app.sqlite"));
  const bob = store.accounts.createMember("Bob").id;
  const host = new ConversationHost(home, store, { model: "a/one" });
  host.availableModels = async () => ["a/one", "a/two", "b/two", "c/off"].map((ref) => ({ provider: ref.split("/")[0], id: ref.split("/")[1] })) as never;
  const gooko = new Gooko(home, store, host, { scheduler: false, autoGreet: false });
  t.after(() => shutDown({ host, gooko, store }, 20_000));
  let key = 0;
  const as =
    (userId: string, role: "owner" | "member") =>
    async <T = Record<string, unknown>>(method: RequestMethod, params: Record<string, unknown>): Promise<T> => {
      authorize(store, root, { userId, role }, method, params);
      return (await gooko.handle(method, params, `k${++key}`, { userId, role, deviceId: `d-${userId}` } as ClientContext)) as T;
    };
  const asBob = as(bob, "member");
  const settingsOfBob = async () => (await asBob<SettingsSnapshot>("settings.get", {})).settings;
  const runsOn = (id: string) => store.conversation(id)?.model;
  const ownModel = (id: string) => host.conversationInfo(id)?.ownModel;
  return { home, store, gooko, bob, asBob, asOwner: as(TEST_USER, "owner"), settingsOfBob, runsOn, ownModel };
}

test("a member who changes one default goes on following the admin in the others", async (t) => {
  for (const settings of [{}, { assistantModel: undefined }]) {
    const { home, bob, asBob, asOwner, settingsOfBob, runsOn } = install(t, settings);
    await asBob("settings.update", { model: "b/two" });
    await asBob("settings.update", { thinkingLevel: "high" });
    assert.deepEqual(loadPersonSettings(home, bob).defaults, { model: "b/two", thinkingLevel: "high" });
    assert.deepEqual(mainUses(home, bob), { model: "a/one", thinking: "medium" }, "their choice for tasks says nothing about assistants");
    await asOwner("settings.update", { assistantModel: "a/two", assistantThinkingLevel: "low" });
    assert.deepEqual(mainUses(home, bob), { model: "a/two", thinking: "low" });
    assert.equal(runsOn(mainOf(bob)), "a/two");
    assert.equal((await settingsOfBob()).model, "b/two");
  }
});

test("a model turned off or signed out is passed over wherever it was chosen, and counts again once it is back", async (t) => {
  const { home, store, bob, asBob, asOwner, settingsOfBob, runsOn } = install(t);
  await asBob("settings.update", { model: "b/two", assistantModel: "a/two" });
  const { assistant } = await asBob<{ assistant: AssistantInfo }>("assistants.save", { name: "Helper", model: "b/two", thinking: "high" });
  await asBob("conversations.setModel", { id: mainOf(bob), model: "b/two" });
  await asBob("schedules.save", { name: "Digest", kind: "cron", cronExpr: "0 9 * * *", prompt: "x", model: "b/two" });
  const schedule = store.listSchedules().find((s) => s.name === "Digest")!;
  const started = (await asBob<{ id: string }>("sessions.create", { title: "Before" })).id;
  const uses = async () => ({
    task: (await settingsOfBob()).model,
    gooko: runsOn(mainOf(bob)),
    assistant: runsOn(assistant.conversationId),
    routine: routineModel({ home }, schedule),
  });
  const chosen = { task: "b/two", gooko: "b/two", assistant: "b/two", routine: "b/two" };
  const next = { task: "a/one", gooko: "a/two", assistant: "a/two", routine: "a/two" };
  assert.deepEqual(await uses(), chosen);

  await asOwner("settings.update", { models: ["a/one", "a/two"] });
  assert.deepEqual(await uses(), next);
  assert.equal(store.conversation(assistant.conversationId)?.thinking, "medium", "the level chosen for that model goes with it");
  assert.equal(runsOn(started), "b/two", "a task keeps the model it began with");
  await asOwner("settings.update", { models: ["a/one", "a/two", "b/two"] });
  assert.deepEqual(await uses(), chosen);

  signInTo(home, "a");
  await asOwner("settings.update", { thinkingLevel: "low" });
  assert.deepEqual(await uses(), next);
  const created = (await asBob<{ id: string }>("sessions.create", { title: "After" })).id;
  assert.equal(runsOn(created), "a/one", "a new task starts on a model that answers");
});

test("a model that is off cannot be chosen anywhere, and one already there may be saved again", async (t) => {
  const { store, bob, asBob, asOwner } = install(t);
  const gone = zhError(/「c\/off」暂时用不了/);
  await assert.rejects(asBob("settings.update", { assistantModel: "c/off" }), gone);
  await assert.rejects(asBob("conversations.setModel", { id: mainOf(bob), model: "c/off" }), gone);
  await assert.rejects(asBob("sessions.create", { title: "x", model: "c/off" }), gone);
  await assert.rejects(asBob("assistants.save", { name: "Helper", model: "c/off" }), gone);
  const routine = { name: "Digest", kind: "cron", cronExpr: "0 9 * * *", prompt: "x" };
  await assert.rejects(asBob("schedules.save", { ...routine, model: "c/off" }), gone);

  await asBob("schedules.save", { ...routine, model: "b/two" });
  const { id } = store.listSchedules().find((s) => s.name === "Digest")!;
  const task = (await asBob<{ id: string }>("sessions.create", { title: "x", model: "b/two" })).id;
  await asOwner("settings.update", { models: ["a/one"] });
  await asBob("schedules.save", { ...routine, id, name: "Morning digest", model: "b/two" });
  await asBob("conversations.setModel", { id: task, model: "b/two", thinking: "high" });
  assert.equal(store.conversation(task)?.thinking, "high", "how much a running task thinks can still be changed");
});

test("the apps are told whether an assistant has a model of its own or follows, and can put it back to following", async (t) => {
  const { store, bob, asBob, asOwner, runsOn, ownModel } = install(t);
  const { assistant } = await asBob<{ assistant: AssistantInfo }>("assistants.save", { name: "Helper" });
  for (const id of [mainOf(bob), assistant.conversationId]) {
    // The admin's default by name is a choice too: it does not move with the default.
    await asBob("conversations.setModel", { id, model: "a/one" });
    await asOwner("settings.update", { assistantModel: "a/two" });
    assert.deepEqual([runsOn(id), ownModel(id)], ["a/one", true]);
    await asBob("conversations.setModel", { id, model: "" });
    assert.deepEqual([runsOn(id), ownModel(id)], ["a/two", undefined]);
    await asOwner("settings.update", { assistantModel: "a/one" });
    assert.equal(runsOn(id), "a/one");
  }
  const task = (await asBob<{ id: string }>("sessions.create", { title: "x" })).id;
  await assert.rejects(asBob("conversations.setModel", { id: task, model: "" }));
  assert.equal(store.conversation(task)?.model, "a/one");
});

test("a model named for everyone's Gooko in old settings becomes the owner's own choice, and nobody else's", (t) => {
  const { home, bob } = install(t, { mainModel: "b/two", mainThinkingLevel: "high" });
  assert.deepEqual(mainUses(home, TEST_USER), { model: "b/two", thinking: "high" });
  assert.deepEqual(mainUses(home, bob), { model: "a/one", thinking: "medium" });
  assert.equal("mainModel" in JSON.parse(readFileSync(join(home.root, "settings.json"), "utf8")), false);
});

test("the model of old settings stays the owner's where they had chosen only a level, or where the list does not name it", (t) => {
  const { home } = install(t, { mainModel: "c/off", mainThinkingLevel: "high" }, { mainThinkingLevel: "low" });
  assert.deepEqual(mainUses(home, TEST_USER), { model: "c/off", thinking: "low" });
  const chosen = install(t, { mainModel: "b/two", mainThinkingLevel: "high" }, { mainModel: "a/two" });
  assert.equal(mainUses(chosen.home, TEST_USER).model, "a/two", "what they chose themselves goes first");
});

test("a provider signed out while an update holds the server back is passed over once it lets go", async (t) => {
  const { home, bob, gooko, asBob, runsOn } = install(t);
  await asBob("settings.update", { assistantModel: "b/two" });
  assert.equal(runsOn(mainOf(bob)), "b/two");
  gooko.setHold(true);
  signInTo(home, "a");
  gooko.setHold(false);
  await until(() => runsOn(mainOf(bob)) === "a/one", "Bob's Gooko on the admin's model");
});

test("an app from before this rule can still take a member back to the defaults", async (t) => {
  const { home, bob, asBob } = install(t);
  await asBob("settings.update", { model: "b/two", assistantModel: "a/two" });
  // As its "Reset to defaults" sends it: six keys at once.
  await asBob("settings.update", { model: "", mainModel: "", mainThinkingLevel: "", thinkingLevel: "", assistantModel: "", assistantThinkingLevel: "" });
  assert.deepEqual(loadPersonSettings(home, bob).defaults, {});
});
