import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { isShownInTurn, receiptCard, shownReceipts } from "../apps/desktop/src/receipts.ts";
import { formatBridgeJson } from "../extensions/bridge-format.ts";
import { writeHistory } from "../extensions/history-hint.ts";
import { projectDifferences, summarizeProjectChanges } from "../src/projects/changes.ts";
import type { ProjectDetail, ScheduleInfo } from "../src/protocol.ts";
import { profileChanges, projectChanges, scheduleChanges, skillChanges } from "../src/receipt-changes.ts";
import { lineChanges } from "../src/shared/line-diff.ts";
import { FOR_PERSON, joinReceipts, latestReceipts, receiptOf, type ToolReceipt } from "../src/shared/receipts.ts";
import { tallyEntries } from "../src/shared/turn-tally.ts";
import { scratch } from "./helpers.ts";

interface Call {
  readonly id: string;
  readonly name: string;
  readonly arguments: unknown;
}

/** One receipt for each call that kept something, as the server hangs them on the calls' results (src/entry-projection.ts). */
function receiptsOf(calls: readonly Call[], results: ReadonlyMap<string, { isError: boolean; text: string }>): ToolReceipt[] {
  return calls.flatMap((call) => {
    const result = results.get(call.id);
    const receipt = result && receiptOf(call.name, call.arguments, result);
    return receipt ? [receipt] : [];
  });
}

/** The receipts of one turn as the server sends them: each joined with those before it that changed the same thing. */
function joinedReceipts(receipts: readonly ToolReceipt[]): ToolReceipt[] {
  const results = receipts.map(
    (receipt, seq) => ({ seq, id: `r${seq}`, kind: "tool_result", callId: `c${seq}`, isError: false, output: "", receipt }) as const,
  );
  return tallyEntries(results).entries.flatMap((entry) => (entry.kind === "tool_result" && entry.receipt ? [entry.receipt] : []));
}

/** A turn's receipts as the desktop shows them: one for each thing changed, with project names. */
const shown = (calls: readonly Call[], results: ReadonlyMap<string, { isError: boolean; text: string }>, projectTitle: (id: string) => string) =>
  shownReceipts(latestReceipts(joinedReceipts(receiptsOf(calls, results))), projectTitle);

test("receipts project completed maintenance & memory writes and skips errors or unrelated writes", () => {
  const calls = [
    { id: "c1", name: "save_user_context", arguments: { content: "# Owner" } },
    { id: "c2", name: "save_project", arguments: { id: "demo" } },
    { id: "c3", name: "save_action", arguments: { project: "demo", name: "review" } },
    { id: "c4", name: "save_skill", arguments: { name: "weekly-digest", description: "Weekly rollup" } },
    { id: "c4b", name: "save_schedule", arguments: { name: "Daily PR check" } },
    { id: "c5", name: "write", arguments: { path: "/Users/me/.gooko/assistants/gooko/memory/preferences.md" } },
    { id: "c6", name: "edit", arguments: { path: "memory/preferences.md" } }, // duplicate -> collapsed
    { id: "c7", name: "write", arguments: { path: "src/index.ts" } }, // non-memory -> ignored
    { id: "c8", name: "save_project", arguments: { id: "failed" } }, // errored -> ignored
    { id: "c9", name: "save_project", arguments: { id: "noop" } }, // no changes -> ignored
  ];
  const results = new Map([
    ["c1", { isError: false, text: JSON.stringify({ chars: 42 }) }],
    ["c2", { isError: false, text: JSON.stringify({ changed: ["env"], summary: "env: +FOO" }) }],
    ["c3", { isError: false, text: JSON.stringify({ action: { name: "review" } }) }],
    ["c4", { isError: false, text: JSON.stringify({ name: "weekly-digest", existed: false }) }],
    ["c4b", { isError: false, text: JSON.stringify({ schedule: { id: "daily-pr-check", name: "Daily PR check" } }) }],
    ["c5", { isError: false, text: "ok" }],
    ["c6", { isError: false, text: "ok" }],
    ["c7", { isError: false, text: "ok" }],
    ["c8", { isError: true, text: "permission denied" }],
    ["c9", { isError: false, text: JSON.stringify({ changed: [], summary: "no changes" }) }],
  ]);

  const receipts = shown(calls, results, (id) => (id === "demo" ? "Demo App" : id));

  // On the wire a project is its id (a client looks its name up), and each call has a receipt of its own.
  const wire = receiptsOf(calls, results);
  assert.deepEqual(
    wire.map((receipt) => receipt.key),
    [
      "profile:USER.md",
      "project:demo",
      "action:demo:review",
      "skill:assistant:weekly-digest",
      "schedule:daily-pr-check",
      "memory:memory/preferences.md",
      "memory:memory/preferences.md",
    ],
  );
  assert.deepEqual(wire[1], { key: "project:demo", kind: "project", target: "demo", project: "demo", detail: "env: +FOO" });
  assert.deepEqual(wire[2], { key: "action:demo:review", kind: "action", target: "/review", project: "demo" });

  assert.deepEqual(receipts, [
    {
      key: "profile:USER.md",
      kind: "profile",
      target: "USER.md",
      detail: "42 chars",
      section: "personalization",
      preview: { mode: "write", content: "# Owner" },
    },
    { key: "project:demo", kind: "project", target: "Demo App", detail: "env: +FOO", section: "project:demo" },
    { key: "action:demo:review", kind: "action", target: "/review", detail: "Demo App", section: "project:demo" },
    { key: "skill:assistant:weekly-digest", kind: "skill", target: "weekly-digest", detail: "Weekly rollup", section: "skills" },
    { key: "schedule:daily-pr-check", kind: "schedule", target: "Daily PR check", section: "routines" },
    { key: "memory:memory/preferences.md", kind: "memory", target: "memory/preferences.md" },
  ]);
});

test("receipts capture written memory content and strips unchanged anchor lines from edits", () => {
  const calls = [
    {
      id: "m1",
      name: "edit",
      arguments: {
        path: "memory/mac-mini-setup.md",
        edits: [
          {
            oldText: "## Power\n- Display sleep: 10m",
            newText: "## Power\n- Display sleep: 10m\n- Screen lock: disabled",
          },
        ],
      },
    },
    {
      id: "m2",
      name: "edit",
      arguments: {
        path: "memory/mac-mini-setup.md",
        oldText: "- Auto sleep: on",
        newText: "- Auto sleep: off",
      },
    },
    {
      id: "m3",
      name: "write",
      arguments: {
        path: "/Users/me/.gooko/assistants/gooko/memory/notes.md",
        content: "# Notes\n- Keep things simple",
      },
    },
  ];
  const results = new Map([
    ["m1", { isError: false, text: "ok" }],
    ["m2", { isError: false, text: "ok" }],
    ["m3", { isError: false, text: "ok" }],
  ]);

  const receipts = shown(calls, results, (id) => id);

  assert.deepEqual(receipts, [
    {
      key: "memory:memory/mac-mini-setup.md",
      kind: "memory",
      target: "memory/mac-mini-setup.md",
      preview: {
        mode: "edit",
        changes: [{ added: "- Screen lock: disabled" }, { removed: "- Auto sleep: on", added: "- Auto sleep: off" }],
      },
    },
    {
      key: "memory:memory/notes.md",
      kind: "memory",
      target: "memory/notes.md",
      preview: {
        mode: "write",
        content: "# Notes\n- Keep things simple",
      },
    },
  ]);
});

test("a receipt's preview is never cut in the middle of an emoji: half of one is not JSON an iOS app can read", () => {
  const ok = { isError: false, text: "ok" };
  // A whole write is cut at 1600 characters and each side of an edit at 800: the emoji is moved across both.
  for (let pad = 1590; pad <= 1602; pad += 1) {
    const receipt = receiptOf("write", { path: "/Users/me/.gooko/memory/notes.md", content: `${"n".repeat(pad)}😀😀😀 and more` }, ok);
    assert.ok(receipt?.preview?.content?.isWellFormed(), `a write with ${pad} characters before the emoji`);
  }
  for (let pad = 790; pad <= 802; pad += 1) {
    const text = `${"e".repeat(pad)}😀😀😀 and more`;
    const receipt = receiptOf("edit", { path: "memory/notes.md", oldText: `old ${text}`, newText: `new ${text}` }, ok);
    const change = receipt?.preview?.changes?.[0];
    assert.ok(change?.added?.isWellFormed() && change.removed?.isWellFormed(), `an edit with ${pad} characters before the emoji`);
  }
  // The case that broke: the cut at 1600 fell between the two halves.
  const cutAt = receiptOf("write", { path: "memory/notes.md", content: `${"n".repeat(1598)}😀😀 and more` }, ok);
  assert.equal(cutAt?.preview?.content, `${"n".repeat(1598)}…`);
});

test("a receipt's names and detail are a line each, however long the call's arguments made them", () => {
  const long = "n".repeat(300_000);
  const skill = receiptOf("save_skill", { name: `skill-${long}`, description: `What it is for. ${long}` }, { text: "{}" });
  assert.ok(skill);
  assert.ok(skill.target.length <= 200 && skill.target.endsWith("…"));
  assert.ok((skill.detail?.length ?? 0) <= 400 && skill.detail?.startsWith("What it is for."));
  const action = receiptOf("save_action", { project: `p-${long}`, name: `deploy-${long}` }, { text: "{}" });
  assert.ok(action && action.key.length <= 600 && action.target.length <= 200 && (action.project?.length ?? 0) <= 200);
  assert.ok(JSON.stringify([skill, action]).length < 4000);
  // One that fits is as it was.
  assert.deepEqual(receiptOf("save_skill", { name: "release-notes", description: "Writes the notes" }, { text: "{}" }), {
    key: "skill:assistant:release-notes",
    kind: "skill",
    target: "release-notes",
    detail: "Writes the notes",
  });
});

test("a turn's strip leaves out the memory notes the assistant keeps as it goes, and shows the rest", () => {
  const memory: ToolReceipt = { key: "memory:memory/notes.md", kind: "memory", target: "memory/notes.md" };
  const skill: ToolReceipt = { key: "skill:review", kind: "skill", target: "review" };
  const profile: ToolReceipt = { key: "profile", kind: "profile", target: "USER.md" };
  assert.deepEqual([memory, skill, profile].filter(isShownInTurn), [skill, profile]);
});

test("something saved and deleted in one turn is not said to be saved; saved again after it, it is", () => {
  const saved: ToolReceipt = { key: "schedule:daily", kind: "schedule", target: "Daily" };
  const gone: ToolReceipt = { key: "schedule-delete:daily", kind: "schedule-delete", target: "daily" };
  const other: ToolReceipt = { key: "schedule:weekly", kind: "schedule", target: "Weekly" };
  assert.deepEqual(latestReceipts([saved, other, gone]).filter(isShownInTurn), [other]);
  assert.deepEqual(latestReceipts([gone, saved]).filter(isShownInTurn), [saved]);
});

test("a skill deleted for one assistant does not hide that the shared one of its name was saved", () => {
  const saved = receiptOf("save_skill", { scope: "shared", name: "review", description: "Reviews" }, { text: "{}" })!;
  const gone = receiptOf("delete_skill", { name: "review" }, { text: "{}" })!;
  assert.deepEqual(latestReceipts([saved, gone]).filter(isShownInTurn), [saved]);
  // The same one, deleted, is gone.
  const goneToo = receiptOf("delete_skill", { scope: "shared", name: "review" }, { text: "{}" })!;
  assert.deepEqual(latestReceipts([saved, goneToo]).filter(isShownInTurn), []);
});

test("something saved again after it was deleted says nothing of what it was before", () => {
  const save = (from: { description: string; body: string } | undefined, body: string) => {
    const skill = (text: string) => ({ description: "Reviews", body: text, manualOnly: false });
    return { ...receiptOf("save_skill", { name: "review" }, { text: "{}" })!, changes: skillChanges(from && skill(from.body), skill(body)) };
  };
  const gone = receiptOf("delete_skill", { name: "review" }, { text: "{}" })!;
  const old = { description: "Reviews", body: "Read the diff." };
  const again = save(undefined, "Run the tests.");
  assert.deepEqual(latestReceipts(joinedReceipts([save(old, "Read it twice."), gone, again])).filter(isShownInTurn), [again]);
});

test("the card over something changed and changed back shows what it says now, and is not empty", () => {
  const preview = { mode: "write", content: "- Tabs" } as const;
  const receipt = { key: "profile:USER.md", kind: "profile", target: "USER.md" } as const;
  assert.deepEqual(receiptCard({ ...receipt, changes: [], preview }), { preview });
  const changes = [{ field: "profile", to: "- Tabs" }] as const;
  assert.deepEqual(receiptCard({ ...receipt, changes, preview }), { changes });
  assert.equal(receiptCard({ ...receipt, changes: [] }), undefined);
});

test("changes a card has no room for are counted, in one call and over several", () => {
  const edit = (from: number, count: number) => {
    const edits = Array.from({ length: count }, (_, at) => ({ oldText: "", newText: `- line ${from + at}` }));
    return receiptOf("edit", { path: "memory/notes.md", edits }, { text: "ok" })!;
  };
  assert.deepEqual([edit(0, 8).preview?.changes?.length, edit(0, 8).preview?.more], [8, undefined]);
  assert.deepEqual([edit(0, 11).preview?.changes?.length, edit(0, 11).preview?.more], [8, 3]);
  const joined = joinReceipts(edit(0, 11), edit(11, 2));
  assert.deepEqual([joined.preview?.changes?.length, joined.preview?.more], [8, 5]);
  // Every other line of a long text is another one.
  const text = (mark: string) => Array.from({ length: 20 }, (_, at) => (at % 2 ? `same ${at}` : `${mark} ${at}`)).join("\n");
  const [change] = profileChanges(text("old"), text("new"));
  assert.equal(change!.pieces!.length + change!.more!, 10);
  // Back to what it was in the pieces shown says nothing of those that are not.
  const profile = (from: string, to: string): ToolReceipt => ({ key: "p", kind: "profile", target: "USER.md", changes: profileChanges(from, to) });
  const back = joinReceipts(profile(text("old"), text("new")), profile(text("new"), text("old"))).changes![0]!;
  assert.equal(back.pieces!.length + back.more!, 20);
});

const daily: ScheduleInfo = {
  id: "daily",
  userId: "u1",
  name: "Daily",
  description: "",
  enabled: true,
  kind: "cron",
  cronExpr: "0 9 * * *",
  timezone: "UTC",
  prompt: "Check the inbox.\nList five.",
  delivery: "findings",
  timeoutMinutes: 10,
  nextRunAt: null,
  lastRunAt: null,
  createdAt: 0,
  updatedAt: 0,
};

test("what changed goes to the person's receipt and not to the model", () => {
  const later = { ...daily, cronExpr: "0 10 * * *", prompt: "Check the inbox.\nList three." };
  const { content, details } = formatBridgeJson({ schedule: { id: "daily", name: "Daily" }, [FOR_PERSON]: { changes: scheduleChanges(daily, later) } });
  assert.equal(content[0]!.text, '{"schedule":{"id":"daily","name":"Daily"}}');
  assert.deepEqual(receiptOf("save_schedule", { id: "daily" }, { text: content[0]!.text, details })?.changes, [
    { field: "when", when: { from: { kind: "cron", cronExpr: "0 9 * * *" }, to: { kind: "cron", cronExpr: "0 10 * * *" } } },
    { field: "prompt", to: later.prompt, pieces: [{ removed: "List five.", added: "List three." }] },
  ]);
  // A new one says what it is, with nothing before it.
  assert.deepEqual(scheduleChanges(undefined, { ...daily, timeoutMinutes: 30 }), [
    { field: "when", when: { to: { kind: "cron", cronExpr: "0 9 * * *" } } },
    { field: "timeout", to: "30" },
    { field: "prompt", to: daily.prompt },
  ]);
});

test("the card over something new says what it is and when it runs, not how it works; over a change, all that changed", () => {
  const card = (kind: "schedule" | "skill", changes: ToolReceipt["changes"]) =>
    receiptCard({ key: kind, kind, target: "Daily", ...(changes ? { changes } : {}) })?.changes?.map(({ field }) => field);
  const later = { ...daily, description: "Reads the inbox", timeoutMinutes: 30, prompt: "Check the inbox.\nList three." };
  assert.deepEqual(card("schedule", scheduleChanges(undefined, later)), ["when", "description"]);
  // Nothing else says what it is for.
  assert.deepEqual(card("schedule", scheduleChanges(undefined, daily)), ["when", "prompt"]);
  assert.deepEqual(card("schedule", scheduleChanges(daily, later)), ["description", "timeout", "prompt"]);
  const skill = { description: "Reviews", body: "Read the diff.", manualOnly: false };
  assert.deepEqual(card("skill", skillChanges(undefined, skill)), ["description"]);
  assert.deepEqual(card("skill", skillChanges(skill, { ...skill, body: "Read it twice." })), ["body"]);
});

test("who does a scheduled task, what it follows up and that only its person starts a skill are said when they change", () => {
  const watch: ScheduleInfo = { ...daily, kind: "watch", assistant: "travel" };
  assert.deepEqual(scheduleChanges(watch, { ...watch, assistant: "mail" }, { before: "t-1", after: "t-2" }), [
    { field: "assistant", from: "travel", to: "mail" },
    { field: "task", from: "t-1", to: "t-2" },
  ]);
  const skill = { description: "Reviews", body: "Read the diff.", manualOnly: false };
  assert.deepEqual(skillChanges(skill, { ...skill, manualOnly: true }), [{ field: "manualOnly", from: "false", to: "true" }]);
  assert.deepEqual(
    skillChanges(undefined, skill).map(({ field }) => field),
    ["description", "body"],
  );
});

test("two saves of one turn say what came of both, from before the first", () => {
  const receipt = (before: ScheduleInfo, after: ScheduleInfo): ToolReceipt => ({
    key: "schedule:daily",
    kind: "schedule",
    target: "Daily",
    changes: scheduleChanges(before, after),
  });
  const second = { ...daily, cronExpr: "0 10 * * *", timeoutMinutes: 20 };
  const third = { ...second, cronExpr: "0 11 * * *", timeoutMinutes: 30 };
  assert.deepEqual(joinReceipts(receipt(daily, second), receipt(second, third)).changes, scheduleChanges(daily, third));
  // Made and then changed: as it is now, not as it was made.
  const reworded = { ...daily, prompt: "Check the inbox.\nList three.", description: "Mail" };
  assert.deepEqual(joinReceipts({ ...receipt(daily, daily), changes: scheduleChanges(undefined, daily) }, receipt(daily, reworded)).changes, [
    { field: "when", when: { to: { kind: "cron", cronExpr: "0 9 * * *" } } },
    { field: "prompt", to: reworded.prompt },
    { field: "description", to: "Mail" },
  ]);
  // Changed and changed back: nothing did.
  const other = { ...second, enabled: false, prompt: reworded.prompt, description: "Mail" };
  assert.deepEqual(joinReceipts(receipt(daily, other), receipt(other, daily)).changes, []);
});

test("variables given new values in two saves are all named, and a follow-up's first check is said", () => {
  const values = (to: string): ToolReceipt => ({ key: "project:app", kind: "project", target: "app", changes: [{ field: "envValues", to }] });
  assert.deepEqual(joinReceipts(values("FOO, BAR"), values("BAR, BAZ")).changes, [{ field: "envValues", to: "FOO, BAR, BAZ" }]);
  const watch: ScheduleInfo = { ...daily, kind: "watch", runAt: 1000, untilAt: 9000 };
  assert.deepEqual(scheduleChanges(watch, { ...watch, runAt: 2000 }), [{ field: "firstCheck", from: "1000", to: "2000" }]);
});

test("the agent and the person's card are told the same of a project, and neither a variable's value", () => {
  const script = (content = "", path?: string) => ({ content, path, source: "none", sharedWith: [] });
  const folder = (path: string, more = {}) => ({
    path,
    name: path.slice(1),
    defaultWorktree: false,
    copyFiles: [],
    scripts: { setup: script(), archive: script() },
    ...more,
  });
  const project = (folders: object[], more = {}) =>
    ({
      title: "App",
      folders,
      branchPrefix: "",
      warmPool: false,
      env: { FOO: "secret-1", OLD: "secret-2" },
      scripts: { start: script() },
      ...more,
    }) as unknown as ProjectDetail;
  const before = project([folder("/app"), folder("/lib")]);
  const after = project([folder("/app"), folder("/lib", { defaultWorktree: true, copyFiles: [".env"] })], { env: { FOO: "secret-3", NEW: "secret-4" } });
  const differences = projectDifferences(before, after);
  const told = summarizeProjectChanges(differences);
  assert.deepEqual(told, {
    changed: ["worktree", "copyFiles", "env"],
    summary: "worktree [lib]: false -> true; copyFiles [lib]: 0 -> 1 patterns; env: +NEW ~FOO -OLD",
  });
  const card = projectChanges(differences, after);
  assert.deepEqual(card, [
    { field: "worktree", folder: "lib", from: "false", to: "true" },
    { field: "copyFiles", folder: "lib", to: ".env" },
    { field: "env", to: "FOO\nNEW", pieces: [{ removed: "OLD", added: "NEW" }] },
    { field: "envValues", to: "FOO" },
  ]);
  assert.doesNotMatch(JSON.stringify([differences, card]), /secret/);
  // The same script from another file is a change to save, with nothing in it to show.
  const setup = (path: string) => project([folder("/app", { scripts: { setup: script("echo ok", path), archive: script() } })]);
  const moved = projectDifferences(setup("a.sh"), setup("b.sh"));
  assert.deepEqual(summarizeProjectChanges(moved).changed, ["setupScript"]);
  assert.deepEqual(projectChanges(moved, setup("b.sh")), []);
});

test("the history a compacted session searches leaves out what only the person was shown", () => {
  const file = join(scratch("history"), "history.jsonl");
  const { content, details } = formatBridgeJson({ id: "app", [FOR_PERSON]: { changes: [{ field: "setupScript", to: "echo shown-only" }] } });
  const message = { role: "toolResult", toolCallId: "c1", toolName: "update_project", content, details, isError: false, timestamp: 0 };
  writeHistory(file, [{ type: "message", id: "e1", parentId: null, timestamp: "", message } as never]);
  const written = readFileSync(file, "utf8");
  assert.match(written, /update_project/);
  assert.doesNotMatch(written, /shown-only|"details"/);
});

test("a text's changes are its lines that differ, and of a long line only what is around the change", () => {
  assert.deepEqual(lineChanges("a\nb\nc\nd", "a\nB\nc\nd\ne"), [{ removed: "b", added: "B" }, { added: "e" }]);
  const [piece] = lineChanges(`${"x".repeat(500)}😀 five ${"y".repeat(500)}`, `${"x".repeat(500)}😀 three ${"y".repeat(500)}`);
  assert.match(piece!.removed!, /^…x+😀 five y+…$/);
  assert.match(piece!.added!, /^…x+😀 three y+…$/);
  assert.ok(piece!.added!.length < 80);
  // Cut around an emoji at any place, no half of one is left.
  for (let pad = 20; pad <= 28; pad += 1) {
    const [cutPiece] = lineChanges(`😀😀${"x".repeat(pad)}1${"y".repeat(pad)}😀😀`, `😀😀${"x".repeat(pad)}2${"y".repeat(pad)}😀😀`);
    assert.ok(cutPiece!.removed!.isWellFormed() && cutPiece!.added!.isWellFormed(), `${pad} characters beside the change`);
  }
  assert.deepEqual(profileChanges("- Tabs", "- Tabs\n"), []);
});
