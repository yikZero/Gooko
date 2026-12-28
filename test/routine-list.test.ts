// The routines as they are listed: to an assistant (list_schedules), a summary that fits one tool result and one routine
// whole by id; to the apps, in the order they show them.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MAX_BRIDGE_JSON_CHARS, serializeBridgeJson } from "../extensions/bridge-format.ts";
import { handleGookoDialog } from "../src/gooko/dialog.ts";
import type { ScheduleInfo } from "../src/protocol.ts";
import { routineAnswers } from "../src/routines/requests.ts";
import { validateScheduleInput } from "../src/routines/scheduler.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore, zhError } from "./helpers.ts";

test("list_schedules leaves prompts and scripts out, so many routines still arrive whole; its id reads one in full", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-routine-list-"));
  try {
    const home = testHome(dir);
    const store = testStore(join(dir, "app.sqlite"));
    const longPrompt = "Read the channel and report what needs an answer. ".repeat(80);
    const longScript = 'echo "checking"\n'.repeat(300);
    for (let i = 0; i < 12; i++) {
      const schedule: ScheduleInfo = {
        ...validateScheduleInput({ userId: TEST_USER, id: `watch-${i}`, name: `Watch ${i}`, kind: "manual", prompt: longPrompt, precheckScript: longScript }),
        lastRunAt: null,
        lastSummary: "x".repeat(2000),
        createdAt: 0,
        updatedAt: 0,
      };
      store.upsertSchedule(schedule);
    }
    store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: dir, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
    const ctx = { home, store } as unknown as Parameters<typeof handleGookoDialog>[0];
    const list = (input: Record<string, unknown>) => handleGookoDialog(ctx, store.conversation(TEST_MAIN)!, "list_schedules", input);

    // Whole they are far over what one tool result carries: the summary is what keeps the list readable as JSON.
    assert.ok(serializeBridgeJson({ schedules: store.listSchedules() }).length > MAX_BRIDGE_JSON_CHARS);
    const listed = (await list({})) as { schedules: Record<string, unknown>[] };
    assert.equal(listed.schedules.length, 12);
    const text = serializeBridgeJson(listed);
    assert.ok(text.length <= MAX_BRIDGE_JSON_CHARS, `summary is ${text.length} chars`);
    assert.deepEqual(JSON.parse(text), listed);
    const first = listed.schedules[0]!;
    assert.equal("prompt" in first, false);
    assert.equal("precheck_script" in first, false);
    assert.ok(text.length < 12 * 500, `${text.length} chars for 12 routines`);
    assert.ok(String(first.last_summary).length <= 121);
    assert.equal(first.name, "Watch 0");

    const one = (await list({ id: "watch-3" })) as { schedule: { prompt: string; precheck_script: string } };
    assert.equal(one.schedule.prompt, store.getSchedule("watch-3")!.prompt);
    assert.equal(one.schedule.precheck_script, store.getSchedule("watch-3")!.precheckScript);
    assert.ok(one.schedule.prompt.length > 3000);
    await assert.rejects(list({ id: "nope" }), zhError(/没有这个定时任务/));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("list_schedules leaves out what will not run again but says so, and its times are the ones save_schedule takes", async () => {
  const dir = scratch("routine-ended");
  const home = testHome(dir);
  const store = testStore(join(dir, "app.sqlite"));
  const at = Date.parse("2099-01-05T09:00:00+08:00");
  const add = (id: string, runAt: number, enabled = true) =>
    store.upsertSchedule(
      validateScheduleInput({ userId: TEST_USER, id, name: id, kind: "once", runAt, enabled, prompt: "p", timezone: "Asia/Shanghai" }, runAt - 1000),
    );
  add("reminder", at);
  add("last-week", Date.now() - 7 * 86_400_000, false);
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: dir, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  const ctx = { home, store } as unknown as Parameters<typeof handleGookoDialog>[0];
  type Listed = { schedules: { id: string; run_at: string; next_run?: string }[]; ended?: string };
  const list = (input: Record<string, unknown>) => handleGookoDialog(ctx, store.conversation(TEST_MAIN)!, "list_schedules", input) as Promise<Listed>;
  const listed = await list({});
  assert.deepEqual(
    listed.schedules.map((s) => [s.id, s.run_at, Date.parse(s.next_run!)]),
    [["reminder", "2099-01-05T09:00+08:00", at]],
  );
  assert.match(listed.ended ?? "", /^1 /);
  assert.equal((await list({ ended: true })).schedules.length, 2);
  store.close();
});

test("the apps get the routines in the order they run next, a paused one by when it would, those that never will last", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-routine-order-"));
  try {
    const store = testStore(join(dir, "app.sqlite"));
    const at = (days: number) => Date.now() + days * 86_400_000;
    const add = (id: string, enabled: boolean, runAt?: number) =>
      store.upsertSchedule({ ...validateScheduleInput({ userId: TEST_USER, id, name: id, kind: runAt ? "once" : "manual", runAt, enabled, prompt: "p" }), id });
    add("by-hand", true);
    add("paused-in-4-days", false, at(4));
    add("in-3-days", true, at(3));
    add("paused-in-2-days", false, at(2));
    add("tomorrow", true, at(1));
    const ctx = { store, secrets: { knownPermanentNames: () => [] } } as unknown as Parameters<typeof routineAnswers>[0];
    const call = { client: { userId: TEST_USER, language: "en" } } as unknown as Parameters<typeof routineAnswers>[1];
    const { schedules } = await routineAnswers(ctx, call)["schedules.list"](call as never);
    assert.deepEqual(
      schedules.map((s) => s.id),
      ["tomorrow", "paused-in-2-days", "in-3-days", "paused-in-4-days", "by-hand"],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
