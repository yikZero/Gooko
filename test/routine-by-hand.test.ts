// A routine an assistant runs by hand: a short run answers the call, a long one lets the turn go and is told when over.

import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import type { ScheduleDelivery } from "../src/protocol.ts";
import { handleRoutineDialog } from "../src/routines/dialog.ts";
import { validateScheduleInput } from "../src/routines/scheduler.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore } from "./helpers.ts";

type End = { runId: number; status: string; summary?: string };

function setup(name: string, delivery: ScheduleDelivery = "findings") {
  const root = scratch(name);
  const store = testStore(join(root, "app.sqlite"));
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: root, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  store.upsertSchedule(validateScheduleInput({ userId: TEST_USER, id: "report", name: "Report", kind: "manual", prompt: "Write it.", delivery }));
  const run = Promise.withResolvers<End>();
  const notes: { to: string; text: string; wake?: boolean }[] = [];
  const ctx = {
    home: testHome(root),
    store,
    scheduler: { active: () => [], runNow: () => run.promise, runPrecheckOnly: () => run.promise },
    routineTargetConversation: () => TEST_MAIN,
    noteTo: (to: string, _subject: string, text: string, options: { wake?: boolean }) => notes.push({ to, text, wake: options.wake }),
  } as unknown as Parameters<typeof handleRoutineDialog>[0];
  const start = () => handleRoutineDialog(ctx, store.conversation(TEST_MAIN)!, undefined, "run_schedule", { id: "report" }) as Promise<Record<string, unknown>>;
  return { store, run, notes, start };
}

test("a run that is over soon answers the call, and nobody is told of it twice", async () => {
  const { store, run, notes, start } = setup("by-hand-short");
  const answer = start();
  run.resolve({ runId: 3, status: "ok", summary: "All well." });
  assert.deepEqual(await answer, { runId: 3, status: "ok", summary: "All well." });
  await run.promise;
  assert.equal(notes.length, 0);
  store.close();
});

test("a long run does not hold the turn that started it, and its end wakes that conversation, a failure too", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const fails of [false, true]) {
    const { store, run, notes, start } = setup(`by-hand-long-${fails}`);
    const answer = start();
    t.mock.timers.tick(60_000);
    assert.equal((await answer).started, true);
    assert.equal(notes.length, 0);
    if (fails) run.reject(new Error("the disk is full"));
    else run.resolve({ runId: 7, status: "ok", summary: "Two reviews are late." });
    await new Promise(setImmediate);
    assert.deepEqual(
      notes.map((note) => [note.to, note.wake]),
      [[TEST_MAIN, true]],
    );
    assert.match(notes[0]!.text, fails ? /the disk is full/ : /run: 7[\s\S]*Two reviews are late/);
    store.close();
  }
});

test("a long run whose result is posted in the same conversation is not to be told again by the assistant", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { store, run, notes, start } = setup("by-hand-posted", "conversation");
  const answer = start();
  t.mock.timers.tick(60_000);
  await answer;
  run.resolve({ runId: 8, status: "ok", summary: "The weekly report." });
  await new Promise(setImmediate);
  assert.match(notes[0]!.text, /do not repeat it/);
  store.close();
});
