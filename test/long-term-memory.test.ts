// Long-term conversations keep what they learned through compaction (extensions/long-term-memory.ts, src/memory/recall.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { HISTORY_HINT_MESSAGE, hintDue } from "../extensions/history-hint.ts";
import { connectHost } from "../extensions/host.ts";
import { compactAfterRuns, rememberedLines, thresholds } from "../extensions/long-term-memory.ts";
import { contextTokens, createTidyRunner, formatLocalTimestamp, readHistory, recallHistory, TIDY_AFTER_MS, tidyDue } from "../src/memory/recall.ts";
import { mainOf } from "../src/people.ts";
import type { InputOrigin } from "../src/protocol.ts";
import { localDate, saveRemembered } from "../src/shared/memory-notes.ts";
import { scratch, TEST_MAIN, TEST_USER, testStore, zhError } from "./helpers.ts";

const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const say = (id: string, role: "user" | "assistant", text: string, minutesAgo: number, tokens = 0) => ({
  id,
  type: "message",
  timestamp: at(minutesAgo),
  message: { role, content: [{ type: "text", text }], ...(tokens ? { usage: { totalTokens: tokens } } : {}) },
});

/** A stored message that names the command it came from, which knows who sent it. */
const sentAs = (key: string, entry: ReturnType<typeof say>) => ({ ...entry, sentAs: key });

test("a summary's `## To remember` lines go to memory/, once", () => {
  const summary =
    "## Goal\nx\n\n## To remember\n- 2026-12-01 Bob 偏好深色主题\n- 2026-12-01 每周五发一次版\n\nEarlier messages are kept word for word; recall_history finds them.";
  assert.deepEqual(rememberedLines(summary), ["- 2026-12-01 Bob 偏好深色主题", "- 2026-12-01 每周五发一次版"]);
  assert.deepEqual(rememberedLines("## To remember\n- (none)\n"), []);
  assert.deepEqual(rememberedLines("## Goal\nnothing to keep"), []);
  const home = scratch("remember");
  assert.equal(saveRemembered(home, rememberedLines(summary), "2026-12-01"), 2);
  assert.equal(saveRemembered(home, ["- 2026-12-01 Bob 偏好深色主题", "- 2026-12-02 新的一条"], "2026-12-02"), 1);
  const file = readFileSync(join(home, "memory", "conversation-notes.md"), "utf8");
  assert.match(file, /^# Noted in conversations\n/);
  assert.equal(file.match(/Bob 偏好深色主题/g)?.length, 1);
  assert.match(file, /## 2026-12-02\n\n- 2026-12-02 新的一条/);
});

test("how full the context is, and which long-term conversations are tidied when left alone", () => {
  const store = testStore(join(scratch("tidy"), "app.sqlite"));
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: "/tmp", title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  store.appendEntries(TEST_MAIN, [say("a", "user", "hi", 120), say("b", "assistant", "hello", 119, 300_000)]);
  assert.equal(contextTokens(store.entries(TEST_MAIN, 40)), 300_000);
  assert.deepEqual(
    tidyDue(store, () => false),
    [TEST_MAIN],
  );
  assert.deepEqual(
    tidyDue(store, () => true),
    [],
    "a running conversation is left alone",
  );
  assert.deepEqual(
    tidyDue(store, () => false, Date.now() - TIDY_AFTER_MS),
    [],
    "not yet an hour",
  );
  // Small, or just compacted: nothing to do.
  const compaction = { id: "c", type: "compaction", timestamp: at(100), summary: "…" };
  store.appendEntries(TEST_MAIN, [compaction]);
  assert.equal(contextTokens(store.entries(TEST_MAIN, 40)), undefined);
  assert.deepEqual(
    tidyDue(store, () => false),
    [],
  );
  store.upsertConversation({ id: "s1", kind: "session", cwd: "/tmp", title: "s", userId: TEST_USER, ownerConversation: TEST_MAIN });
  store.appendEntries("s1", [say("s-a", "assistant", "done", 120, 900_000)]);
  assert.deepEqual(
    tidyDue(store, () => false),
    [],
    "coding sessions keep their context",
  );
  store.close();
});

test("recall finds earlier words in the person's own conversations only", () => {
  const store = testStore(join(scratch("recall"), "app.sqlite"));
  const bob = store.accounts.createMember("Bob");
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: "/tmp", title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  store.upsertConversation({ id: mainOf(bob.id), kind: "main", cwd: "/tmp", title: "Pip", userId: bob.id, ownerConversation: mainOf(bob.id) });
  store.appendEntries(TEST_MAIN, [say("m1", "user", "我的测试账号是 qa12345", 300), say("m2", "assistant", "记下了", 299)]);
  store.appendEntries(mainOf(bob.id), [say("k1", "user", "qa12345 是 Alice 的账号", 200)]);
  const row = store.conversation(TEST_MAIN)!;
  const found = recallHistory(store, row, { query: "qa12345" });
  assert.equal(found.matches.length, 1);
  assert.equal(found.matches[0]!.from, "person");
  assert.equal(recallHistory(store, row, { query: "qa12345", everywhere: true }).matches.length, 1, "Bob's words are not Alice's to find");
  const read = readHistory(store, row, { seq: found.matches[0]!.seq, after: 1 });
  assert.match(read.messages[0]!, /person: 我的测试账号是 qa12345/);
  assert.match(read.messages[1]!, /you: 记下了/);
  assert.throws(() => readHistory(store, row, { seq: 1, conversation: mainOf(bob.id) }), zhError(/没有这个对话/));
  store.close();
});

test("when a long-term conversation is compacted depends on its model's window", () => {
  // Claude and Gemini: a million tokens, compacted at 400k all the same; OpenAI: about a quarter; smaller windows scale down.
  assert.deepEqual(thresholds(1_000_000), { compactAt: 400_000, flushAt: 360_000, tidyMin: 250_000 });
  assert.deepEqual(thresholds(272_000), { compactAt: 190_400, flushAt: 171_360, tidyMin: 136_000 });
  assert.deepEqual(thresholds(200_000), { compactAt: 140_000, flushAt: 126_000, tidyMin: 100_000 });
});

test("a coding session is compacted after a run that left its context past the same size, with Pi's own summary", () => {
  let settled: ((event: unknown, ctx: unknown) => void) | undefined;
  compactAfterRuns({
    on: (name: string, handler: (event: unknown, ctx: unknown) => void) => {
      if (name === "agent_settled") settled = handler;
    },
  } as unknown as ExtensionAPI);
  const asked: { customInstructions?: string; onComplete?: () => void; onError?: (error: Error) => void }[] = [];
  const notices: string[] = [];
  connectHost({ ask: async () => undefined, log: (line) => notices.push(line) });
  const after = (tokens: number | null, contextWindow = 1_000_000, aborted = false) =>
    settled?.(
      { aborted },
      {
        getContextUsage: () => ({ tokens, contextWindow, percent: null }),
        compact: (options: (typeof asked)[number]) => asked.push(options),
      },
    );

  // Under the size, or of unknown size (just compacted): left alone.
  after(399_999);
  after(null);
  // Stopped by its person, who is about to say what next: not kept waiting behind a summary.
  after(500_000, 1_000_000, true);
  assert.equal(asked.length, 0);

  after(400_000);
  assert.equal(asked.length, 1);
  assert.equal(asked[0]?.customInstructions, undefined, "Pi's own summary, not the long-term one");
  // Not asked again while that one runs; again once it is done.
  after(450_000);
  assert.equal(asked.length, 1);
  asked[0]?.onComplete?.();
  after(450_000);
  assert.equal(asked.length, 2);
  // One that failed is said, and the next run can ask again.
  asked[1]?.onError?.(new Error("no key"));
  assert.deepEqual(notices, ["compaction-failed no key"]);
  // A smaller window is compacted earlier.
  after(150_000, 200_000);
  assert.equal(asked.length, 3);
});

test("a session is told where its original messages are once after each compaction, also when it was restarted", () => {
  const compaction = { type: "compaction" };
  const hint = { type: "custom_message", customType: HISTORY_HINT_MESSAGE };
  const reply = { type: "message" };
  assert.equal(hintDue([reply]), false);
  // Compacted in the middle of a run: the replies after it do not make up for the hint.
  assert.equal(hintDue([reply, compaction, reply]), true);
  assert.equal(hintDue([compaction, hint, reply]), false);
  assert.equal(hintDue([compaction, hint, reply, compaction]), true);
});

test("localDate and formatLocalTimestamp use local calendar time", () => {
  const sample = new Date(2026, 11, 1, 0, 30, 0);
  assert.equal(localDate(sample), "2026-12-01");
  assert.equal(formatLocalTimestamp(sample.getTime()), "2026-12-01 00:30");
});

test("readHistory respects total char budget around the anchor seq and reports remaining messages", () => {
  const store = testStore(join(scratch("recall-budget"), "app.sqlite"));
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: "/tmp", title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  store.appendEntries(TEST_MAIN, [
    say("m1", "user", `before-2 ${"a".repeat(300)}`, 50),
    say("m2", "assistant", `before-1 ${"b".repeat(300)}`, 49),
    say("m3", "user", `anchor-hit ${"c".repeat(300)}`, 48),
    say("m4", "assistant", `after-1 ${"d".repeat(300)}`, 47),
    say("m5", "user", `after-2 ${"e".repeat(300)}`, 46),
  ]);
  const row = store.conversation(TEST_MAIN)!;
  const hit = recallHistory(store, row, { query: "anchor-hit" }).matches[0]!;
  const bounded = readHistory(store, row, { seq: hit.seq, before: 5, after: 5 }, 750);
  assert.ok(
    bounded.messages.some((m) => m.includes("anchor-hit")),
    "anchor message is always kept",
  );
  assert.ok(bounded.messages.length < 5, "surrounding messages are bounded by maxChars");
  assert.equal((bounded.older ?? 0) + (bounded.newer ?? 0), 5 - bounded.messages.length, "what the budget clipped is counted");
  assert.equal(bounded.newest, formatLocalTimestamp(at(46)));
  store.close();
});

test("a task's latest messages are read without a position: who wrote each, what a call ran and that it failed", () => {
  const store = testStore(join(scratch("read-task"), "app.sqlite"));
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: "/tmp", title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  store.upsertConversation({ id: "helper", kind: "assistant", cwd: "/tmp", title: "Pip", userId: TEST_USER, ownerConversation: "helper" });
  store.upsertConversation({ id: "s1", kind: "session", cwd: "/tmp", title: "Fix it", userId: TEST_USER, ownerConversation: TEST_MAIN });
  const sent = (key: string, origin: InputOrigin, text: string) => {
    store.recordCommand(key, "s1", { type: "prompt", message: text }, { origin, intent: "chat" });
    return sentAs(key, say(key, "user", text, 60));
  };
  const call = (id: string, name: string, args: object) => ({
    ...say(id, "assistant", "", 50),
    message: { role: "assistant", content: [{ type: "toolCall", id, name, arguments: args }] },
  });
  const result = (id: string, toolName: string, text: string, isError: boolean) => ({
    ...say(id, "assistant", "", 49),
    message: { role: "toolResult", toolCallId: id, toolName, content: [{ type: "text", text }], isError },
  });
  const wordless = (id: string, minutesAgo: number, end: object) => ({
    ...say(id, "assistant", "", minutesAgo),
    message: { role: "assistant", content: [], ...end },
  });
  store.appendEntries("s1", [
    ...Array.from({ length: 40 }, (_, i) => say(`old${i}`, "assistant", `earlier ${i}`, 90)),
    sent("c2", `assistant:${TEST_MAIN}`, "Run the tests"),
    sent("c3", "assistant:helper", "And the docs"),
    sent("c4", "owner", "Only the unit tests"),
    call("t1", "bash", { command: "cd app\npnpm test" }),
    result("r1", "bash", `first line\n${"x".repeat(2000)}\nCommand exited with code 1`, true),
    call("t2", "read", { path: "/tmp/app/README.md" }),
    result("r2", "read", "# App", false),
    say("done", "assistant", "All green", 40),
    wordless("lost", 39, { stopReason: "error", errorMessage: "429 rate limit" }),
    wordless("empty", 38, { stopReason: "stop" }),
  ]);
  const row = store.conversation(TEST_MAIN)!;
  const read = readHistory(store, row, { conversation: "s1", before: 30, steps: true });
  const lines = read.messages.map((line) => line.replace(/^#\d+ \S+ \S+ /, ""));
  const from = lines.findIndex((line) => line.includes("And the docs"));
  assert.equal(lines[from - 1], "you: Run the tests");
  assert.equal(lines[from], "Pip: And the docs");
  assert.equal(lines[from + 1], "person: Only the unit tests");
  assert.equal(lines[from + 2], "task: [bash: cd app pnpm test]");
  assert.match(lines[from + 3]!, /^bash FAILED: first line[\s\S]*Command exited with code 1$/);
  assert.match(lines[from + 4]!, /^task: \[read: .*README\.md\]$/);
  assert.equal(lines[from + 5], "read result: # App");
  assert.deepEqual(lines.slice(-2), ["task: All green", "task: (FAILED: 429 rate limit)"]);
  assert.equal(read.newer, undefined, "an empty reply at the end is not something left out");
  assert.equal(read.older, 49 - read.messages.length);

  // Read further back from the first line: what came after it is said.
  const earlier = readHistory(store, row, { conversation: "s1", seq: 10, before: 0, after: 0, steps: true });
  assert.equal(earlier.messages.length, 1);
  assert.deepEqual([earlier.older, earlier.newer, earlier.newest], [9, 40, formatLocalTimestamp(at(38))]);
  store.close();
});

/** A task's conversation as Pi stores it: a reply that calls tools has its words and its calls in one message. */
function taskLog() {
  const store = testStore(join(scratch("read-folded"), "app.sqlite"));
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: "/tmp", title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  store.upsertConversation({ id: "s1", kind: "session", cwd: "/tmp", title: "Fix it", userId: TEST_USER, ownerConversation: TEST_MAIN });
  let n = 0;
  const add = (message: object) => {
    n += 1;
    const entry = { id: `e${n}`, type: "message", timestamp: at(1000 - n), message };
    store.appendEntries("s1", [entry]);
    return n;
  };
  const text = (words: string) => (words ? [{ type: "text", text: words }] : []);
  return {
    store,
    person: (words: string) => add({ role: "user", content: text(words) }),
    reply: (words: string, end: object = {}) => add({ role: "assistant", content: text(words), ...end }),
    call: (command: string, words = "") =>
      add({ role: "assistant", content: [...text(words), { type: "toolCall", id: `call${n + 1}`, name: "bash", arguments: { command } }] }),
    /** The result of the call just before. */
    result: (output: string, isError = false) => add({ role: "toolResult", toolCallId: `call${n}`, toolName: "bash", content: text(output), isError }),
    read: (input: object = {}, maxChars?: number) => readHistory(store, store.conversation(TEST_MAIN)!, { conversation: "s1", ...input }, maxChars),
  };
}
const withoutTime = (line: string) => line.replace(/^(#\S+) \S+ \S+ /, "$1 ");

test("a task is read by what was said: the steps between are one line that keeps every failure, and open up with `steps`", () => {
  const task = taskLog();
  task.person("Fix the login");
  task.call("git status", `Looking first. ${"x".repeat(1000)}`);
  task.result("clean ".repeat(500));
  for (let i = 1; i <= 5; i++) {
    task.call(`pnpm test ${i}`);
    task.result(`running ${"y".repeat(2000)} reason ${i}`, true);
  }
  task.reply("Fixed");
  task.reply("", { stopReason: "error", errorMessage: "429 rate limit" });
  task.person("And the logout");
  task.call("pnpm build");

  const read = task.read();
  const lines = read.messages.map(withoutTime);
  assert.equal(lines.length, 7);
  assert.equal(lines[0], "#1 person: Fix the login");
  assert.match(lines[1]!, /^#2 task: Looking first\. x+…$/);
  assert.ok(lines[1]!.length < 400, "said on the way to a call: cut short");
  const [counts, ...failures] = lines[2]!.split("\n");
  assert.equal(counts, "#2-13 steps: bash 6");
  assert.equal(failures[0], "  FAILED too: #5 #7");
  assert.deepEqual(
    failures.slice(1).map((line) => line.replace(/ running .* /, " … ")),
    [3, 4, 5].map((i) => `  #${3 + 2 * i} FAILED [bash: pnpm test ${i}] … ${i}`),
  );
  assert.deepEqual(lines.slice(3, 6), ["#14 task: Fixed", "#15 task: (FAILED: 429 rate limit)", "#16 person: And the logout"]);
  assert.equal(lines[6], "#17-17 steps: bash 1\n  latest: [bash: pnpm build] (no result yet)");
  assert.deepEqual([read.older, read.newer], [undefined, undefined]);

  // A failure told only by its position is read there, with its call.
  const opened = task.read({ seq: 5, before: 1, after: 0, steps: true });
  assert.equal(withoutTime(opened.messages[0]!), "#4 task: [bash: pnpm test 1]");
  assert.match(opened.messages[1]!, /bash FAILED: running [\s\S]*reason 1$/);
  assert.deepEqual([opened.older, opened.newer], [3, 12]);
  // Read around without `steps`, a position among the steps gives them and the message they followed.
  assert.deepEqual(
    task.read({ seq: 9, before: 0, after: 0 }).messages.map((line) => line.match(/^#\S+/)![0]),
    ["#1", "#2", "#2-13"],
  );
  // Steps that did not fit are left out too, even with nothing said after them.
  const clipped = task.read({ seq: 16, before: 0, after: 0 }, 60);
  assert.deepEqual([clipped.messages.length, clipped.newer, clipped.newest], [1, 1, formatLocalTimestamp(at(1000 - 17))]);
  task.store.close();
});

test("steps that a message came between keep their positions, their call and why they failed", () => {
  const task = taskLog();
  task.person("Fix the login");
  const call = task.call("pnpm test");
  task.person("Only the unit tests");
  const after = [
    {
      id: "late",
      type: "message",
      timestamp: at(900),
      message: { role: "toolResult", toolCallId: `call${call}`, toolName: "bash", content: [{ type: "text", text: "exit code 1" }], isError: true },
    },
    // What Pi notes beside the messages is neither a step nor a message, nor is a reply of blank lines.
    { id: "used", type: "usage", usage: { totalTokens: 1 } },
    { id: "blank", type: "message", timestamp: at(899), message: { role: "assistant", content: [{ type: "text", text: "\n\n" }], stopReason: "stop" } },
  ];
  task.store.appendEntries("s1", after);
  const read = task.read({ before: 1.5 });
  assert.deepEqual(read.messages.map(withoutTime), [
    "#1 person: Fix the login",
    "#2-2 steps: bash 1",
    "#3 person: Only the unit tests",
    "#4-4 steps: bash 1\n  #4 FAILED [bash: pnpm test] exit code 1",
  ]);
  assert.deepEqual([read.older, read.newer], [undefined, undefined]);
  task.store.close();
});

test("a long task is paged back from its end without missing a message, whatever ran between and however short the page", () => {
  const task = taskLog();
  const said: number[] = [];
  for (let turn = 0; turn < 25; turn++) {
    said.push(task.person(`ask ${turn}`));
    for (let i = 0; i < 40; i++) {
      const words = i % 20 === 0 ? `on it ${turn} ${"w".repeat(200)}` : "";
      const seq = task.call("ls", words);
      if (words) said.push(seq);
      task.result("z".repeat(500));
    }
    said.push(task.reply(`done ${turn}`));
  }
  const latest = task.read();
  assert.equal(latest.messages.filter((line) => line.includes("person: ")).length, 5, "the default page reaches back over hundreds of steps");

  for (const maxChars of [undefined, 300, 700]) {
    const seen = new Set<number>();
    let seq: number | undefined;
    for (let page = 0; page < 200; page++) {
      const read = task.read({ ...(seq ? { seq } : {}), after: 0 }, maxChars);
      const spoken = read.messages.filter((line) => !line.includes(" steps: ")).map((line) => Number(line.match(/^#(\d+)/)![1]));
      const first = Number(read.messages[0]!.match(/^#(\d+)/)![1]);
      assert.equal((read.older ?? 0) + spoken.length + (read.newer ?? 0), said.length, "each message is shown or counted");
      for (const at of spoken) seen.add(at);
      if (!read.older) break;
      assert.notEqual(first, seq, "each page goes further back");
      seq = first;
    }
    assert.deepEqual(
      [...seen].sort((a, b) => a - b),
      said,
    );
  }
  task.store.close();
});

test("recall_history looks only in a project's tasks, or only from a time on", () => {
  const store = testStore(join(scratch("recall-filters"), "app.sqlite"));
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: "/tmp", title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  for (const project of ["shop", "blog"])
    store.upsertConversation({ id: `s-${project}`, kind: "session", cwd: "/tmp", title: project, userId: TEST_USER, ownerConversation: TEST_MAIN, project });
  store.appendEntries(TEST_MAIN, [say("m1", "user", "the invoice is late", 300), say("m2", "user", "the invoice came", 10)]);
  store.recordCommand("k1", "s-shop", { type: "prompt", message: "find the invoice" }, { origin: `assistant:${TEST_MAIN}`, intent: "chat" });
  store.appendEntries("s-shop", [sentAs("k1", say("a1", "user", "find the invoice", 200)), say("a2", "assistant", "the invoice is in the drawer", 199)]);
  store.appendEntries("s-blog", [say("b1", "assistant", "a post about an invoice", 200)]);
  const row = store.conversation(TEST_MAIN)!;
  const inShop = recallHistory(store, row, { query: "invoice", project: "shop" }).matches;
  assert.deepEqual(inShop.map((m) => [m.conversation, m.from]).sort(), [
    ["s-shop", "task"],
    ["s-shop", "you"],
  ]);
  assert.deepEqual(
    recallHistory(store, row, { query: "invoice", since: at(60) }).matches.map((m) => m.text),
    ["the invoice came"],
  );
  assert.throws(() => recallHistory(store, row, { query: "invoice", since: "last week" }), /ISO-8601/);
  store.close();
});

test("createTidyRunner retries after failures, blocks overlaps, and marks succeeded activity once", async () => {
  const store = testStore(join(scratch("tidy-runner"), "app.sqlite"));
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: "/tmp", title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  store.appendEntries(TEST_MAIN, [say("a", "user", "hi", 120), say("b", "assistant", "hello", 119, 300_000)]);

  let attempts = 0;
  let shouldFail = true;
  let skipped = false;
  let releaseSecond: (() => void) | undefined;
  const errors: unknown[] = [];
  const run = createTidyRunner(
    store,
    () => false,
    async () => {
      attempts += 1;
      if (shouldFail) throw new Error("transient tidy error");
      if (skipped) return false;
      await new Promise<void>((resolve) => {
        releaseSecond = resolve;
      });
      return true;
    },
    (_id, err) => errors.push(err),
  );

  // First sweep fails: must NOT permanently mark tidied.
  await Promise.all(run());
  assert.equal(attempts, 1);
  assert.equal(errors.length, 1);

  // A sweep the host skipped (draining) is not a tidy either.
  shouldFail = false;
  skipped = true;
  await Promise.all(run());
  assert.equal(attempts, 2);
  skipped = false;

  // The next sweep retries; while in flight, another sweep must not start a duplicate run.
  const secondJobs = run();
  assert.equal(attempts, 3);
  assert.equal(run().length, 0, "in-flight tidy prevents overlapping trigger");
  releaseSecond?.();
  await Promise.all(secondJobs);

  // After success, the same activity timestamp is not tidied again until new activity arrives.
  assert.equal(run().length, 0);
  store.appendEntries(TEST_MAIN, [say("c", "assistant", "more", 90, 320_000)]);
  const afterNew = run();
  assert.equal(afterNew.length, 1);
  releaseSecond?.();
  await Promise.all(afterNew);
  store.close();
});
