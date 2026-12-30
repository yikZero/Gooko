// The change that writes what was stored before in today's shape (src/migrations/021-one-shape.ts), on a database as the
// version before left it: an old conversation is read as it was, by code that knows only the names and forms of today.
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { projectEntries } from "../src/entry-projection-batch.ts";
import { loadFollowState } from "../src/sessions/pr-follow-state.ts";
import { Store } from "../src/store.ts";
import { extractPreview } from "../src/store-format.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome } from "./helpers.ts";

type Row = { readonly id: string; readonly [key: string]: unknown };
const says = (id: string, content: unknown, more = {}): Row => ({
  id,
  type: "message",
  timestamp: "2026-12-10T08:00:00.000Z",
  message: { role: "assistant", content, stopReason: "stop", ...more },
});
const text = (words: string) => ({ type: "text", text: words });
const call = (id: string, name: string, args: unknown) => ({ type: "toolCall", id, name, arguments: args });
const result = (id: string, callId: string, toolName: string, more = {}): Row => ({
  id,
  type: "message",
  timestamp: "2026-12-10T08:00:05.000Z",
  message: { role: "toolResult", toolCallId: callId, toolName, content: [text("{}")], ...more },
});

/** The store as this version opens it, of a database at version 20 with these entries in the main conversation. */
function updated(name: string, entries: readonly Row[], also: (db: DatabaseSync) => void = () => {}) {
  const root = scratch(name);
  const path = join(root, "app.sqlite");
  const before = new Store(path);
  before.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: root, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  before.appendEntries(TEST_MAIN, entries);
  before.close();
  const db = new DatabaseSync(path);
  also(db);
  db.exec("PRAGMA user_version = 20");
  db.close();
  const store = new Store(path);
  const rows = store.entries(TEST_MAIN, 100);
  return { store, rows, shown: projectEntries(testHome(root), store, TEST_MAIN, rows) };
}

test("calls of tools and arguments that were called something else are shown as before", () => {
  const { store, shown } = updated("one-shape-calls", [
    says(
      "a1",
      [
        call("c1", "send_to_session", { session: "s_1", message: "hi" }),
        call("c2", "send_to_member", { member: "Bob", message: "hi" }),
        call("c3", "routine_runs", { id: "daily" }),
        call("c4", "codemode", { code: "await tools.get_session_digest({}); await tools.get_session_digests({})" }),
        call("c5", "ask_user", { questions: [{ question: "Which?", multiSelect: true, options: [{ label: "A" }, { label: "B" }] }] }),
        call("c6", "save_action", { project: "p", name: "ship" }),
        call("c7", "get_task", { id: "s_1", constructor: "x" }),
      ],
      { stopReason: "toolUse" },
    ),
    result("r1", "c1", "send_to_session"),
    result("r4", "c4", "codemode", {
      nestedCalls: { complete: true, calls: [{ id: "c4/1", name: "get_session_digest", arguments: { session: "s_1" }, status: "ok" }] },
    }),
  ]);
  const [reply, sent, script] = shown;
  assert.ok(reply?.kind === "assistant" && sent?.kind === "tool_result" && script?.kind === "tool_result");
  const calls = reply.parts.flatMap((part) => (part.type === "tool_call" ? [part] : []));
  assert.deepEqual(
    calls.map(({ name, step }) => [name, step.verb, step.target]),
    [
      ["send_to_task", "messageSession", "s_1"],
      ["send_to_member", "messageMember", "Bob"],
      ["list_schedules", "checkRuns", "daily"],
      ["codemode", "script", "get_task、get_session_digests"],
      ["ask_user", "ask", "Which?"],
      ["save_action", "tool", "ship"],
      ["get_task", "checkSession", "s_1"],
    ],
  );
  assert.deepEqual(calls[6]?.args, { id: "s_1", constructor: "x" });
  assert.equal(calls[4]?.questions?.[0]?.multiSelect, true);
  assert.equal(sent.toolName, "send_to_task");
  assert.deepEqual(script.nestedCalls?.calls, [{ id: "c4/1", name: "get_task", summary: '{"id":"s_1"}', status: "ok" }]);
  store.close();
});

test("what a subagent did is still listed under its result", () => {
  const toolCalls = [
    { name: "grep", summary: "auth", status: "ok", durationMs: 12 },
    { name: "bash", summary: "git log", status: "error", error: "failed" },
  ];
  const { store, shown } = updated("one-shape-subagent", [
    says("a1", [call("c1", "subagent", { label: "Check auth", task: "Read it" })], { stopReason: "toolUse" }),
    result("r1", "c1", "subagent", { details: { toolCalls } }),
  ]);
  const [asked, done] = shown;
  assert.ok(asked?.kind === "assistant" && asked.parts[0]?.type === "tool_call" && done?.kind === "tool_result");
  assert.deepEqual([asked.parts[0].step.verb, asked.parts[0].step.target], ["startJob", "Check auth"]);
  assert.deepEqual(done.nestedCalls, {
    complete: true,
    calls: [
      { id: "c1/sub-1", name: "grep", summary: "auth", status: "ok", durationMs: 12 },
      { id: "c1/sub-2", name: "bash", summary: "git log", status: "error", error: "failed" },
    ],
  });
  store.close();
});

test("a reply's hidden to-do line becomes its wrap-up, and is in no text any more", () => {
  const { store, rows, shown } = updated("one-shape-todo", [
    says("a1", [text("The PR is open.\n<!--gooko:todo Review the PR-->")]),
    says("a2", [text("All done.\n<!--gooko:todo none-->")]),
    says("a3", [text(`Fixed.\n<!--gooko:todo ${"看看截图".repeat(12)}-->`)]),
    says("a4", [text("It ends on `<!--gooko:todo look-->` there.\nThen this.")]),
    { id: "n1", type: "custom_message", customType: "gooko-notes", display: true, content: "[Gooko notes]\nIt said: done.\n<!--gooko:todo Look-->\nMore." },
  ]);
  const told = shown
    .slice(0, 4)
    .map((entry) => (entry.kind === "assistant" ? [entry.parts.map((part) => (part.type === "text" ? part.text : part.type)).join(), entry.todo] : entry.kind));
  assert.deepEqual(told, [
    ["The PR is open.", "Review the PR"],
    ["All done.", undefined],
    ["Fixed.", `${"看看截图".repeat(5)}看看截…`],
    ["It ends on `<!--gooko:todo look-->` there.\nThen this.", undefined],
  ]);
  assert.equal(extractPreview(rows[0]!.entry)?.text, "The PR is open.");
  assert.equal((rows[4]!.entry as { content: string }).content, "[Gooko notes]\nIt said: done.\nMore.");
  store.close();
});

test("a session from before the list of worktrees has its own on it, and a followed one says so", () => {
  const seen = { "https://github.com/acme/app/pull/7": {} };
  const { store } = updated("one-shape-sessions", [], (db) => {
    const put = db.prepare(
      "INSERT INTO conversations (id, kind, user_id, cwd, origin, owner_conversation, project, branch, base, workspaces, created_at) VALUES (?, 'session', ?, ?, 'owner', ?, 'app', ?, 'main', ?, 1)",
    );
    const workspace = { repo: "/Users/me/app", name: "app", path: "/w/new", git: true, worktree: true, branch: "new", base: "main", primary: true };
    put.run("s-new", TEST_USER, "/w/new", TEST_MAIN, "new", JSON.stringify([workspace]));
    put.run("s-old", TEST_USER, "/w/old", TEST_MAIN, "old", null);
    const keep = db.prepare("INSERT INTO kv (k, v) VALUES (?, ?)");
    keep.run("pr-follow:s-old", JSON.stringify({ prs: seen, wakes: [1] }));
    keep.run("pr-follow:s-new", JSON.stringify({ on: true, prs: seen, wakes: [] }));
  });
  const [own] = store.conversation("s-old")!.workspaces;
  assert.deepEqual([own?.repo, own?.path, own?.branch, own?.worktree, own?.primary], ["/Users/me/app", "/w/old", "old", true, true]);
  const [old, followed] = ["s-old", "s-new"].map((id) => loadFollowState(store, id));
  assert.deepEqual([old?.on, old?.declined], [false, Object.keys(seen)], "one it had looked at is not taken up by itself");
  assert.deepEqual([followed?.on, followed?.approved, followed?.declined], [true, Object.keys(seen), []]);
  store.close();
});

test("the apps are told to ask for the history anew", () => {
  const { store } = updated("one-shape-generation", [], (db) => db.exec("INSERT INTO kv (k, v) VALUES ('history_generation', 'before')"));
  assert.notEqual(store.kvGet("history_generation"), "before");
  store.close();
});
