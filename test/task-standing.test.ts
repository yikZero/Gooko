// A session's closing message, read for whose move it is and where the work stands when the session did not say
// (extensions/task-standing.ts): when it is read, what comes of the answer, and that the run settles all the same.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { connectHost } from "../extensions/host.ts";
import { parseStanding, parseSummary, readStanding } from "../extensions/task-standing.ts";

const say = (text: string) => ({ type: "text", text });
const call = (name: string, args: unknown = {}) => ({ type: "toolCall", id: name, name, arguments: args });
const user = (text: string) => ({ role: "user", content: [say(text)] });
const reply = (...content: unknown[]) => ({
  role: "assistant",
  content,
  stopReason: content.some((part) => (part as { type?: string }).type === "toolCall") ? "toolUse" : "stop",
});
const result = (toolName: string) => ({ role: "toolResult", toolCallId: toolName, toolName, content: [say("ok")], isError: false });

function harness(answer: string | Error, task: unknown = { unsaid: true, summarized: true, title: "Compare the tools" }) {
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  const sent: unknown[] = [];
  const asked: string[] = [];
  const usage: { kind: string }[] = [];
  connectHost({ ask: async () => undefined, log: () => undefined });
  readStanding(
    {
      on: (event: string, handler: (event: unknown, ctx: unknown) => unknown) => handlers.set(event, handler),
      appendUsage: (record: { kind: string }) => usage.push(record),
    } as unknown as ExtensionAPI,
    async <T>(_method: string, params: unknown) => {
      if (Object.keys(params as object).length === 0) return task as T;
      sent.push(params);
      return { ok: true } as T;
    },
  );
  const streamSimple = (_model: unknown, context: { messages: { content: { text: string }[] }[] }) => {
    asked.push(context.messages[0]!.content[0]!.text);
    return {
      result: async () => {
        if (answer instanceof Error) throw answer;
        return { content: [say(answer)], stopReason: "stop", usage: {} };
      },
    };
  };
  const waiting: unknown[] = [];
  const ctx = { model: { provider: "acme", id: "m1" }, signal: undefined, modelRegistry: { streamSimple }, hasPendingMessages: () => waiting.length > 0 };
  const run = async (messages: unknown[], event: Record<string, unknown> = {}) => {
    await handlers.get("before_agent_start")!({ messageType: "user" }, ctx);
    for (const message of messages) await handlers.get("message_end")!({ message }, ctx);
    const settle = { outcome: "completed", entries: [], continue: false, context: { pendingMessages: [] }, ...event };
    return handlers.get("agent_before_settle")!(settle, ctx);
  };
  return { run, sent, asked, usage, waiting };
}

const DELIVERED = [user("Which of the two?"), reply(call("bash")), result("bash"), reply(say("Take B. Please confirm the price first."))];

test("read once, from what was asked and the closing message; its answer goes to the server and nothing into the conversation", async () => {
  const h = harness("STANDS: person\nLINE: Confirm the price of B");
  assert.equal(await h.run(DELIVERED), undefined);
  assert.deepEqual(h.sent, [{ stands: "person", line: "Confirm the price of B" }]);
  assert.equal(h.asked.length, 1);
  for (const part of ["Compare the tools", "Which of the two?", "Please confirm the price first."]) assert.ok(h.asked[0]!.includes(part), part);
  assert.deepEqual(
    h.usage.map(({ kind }) => kind),
    ["task-standing"],
  );
});

test("no request where the session said it, goes on, or was cut off", async () => {
  const quiet = async (messages: unknown[], event?: Record<string, unknown>, task?: unknown) => {
    const h = harness("STANDS: done\nLINE: x", task);
    await h.run(messages, event);
    return h.asked.length;
  };
  assert.equal(await quiet(DELIVERED, {}, { unsaid: false, summarized: true }), 0, "a mark and a summary of its own are on the task");
  assert.equal(await quiet(DELIVERED, {}, null), 0, "no answer from the server");
  assert.equal(await quiet(DELIVERED, { continue: true }), 0, "the settle check sent it back to work");
  assert.equal(await quiet(DELIVERED, { context: { pendingMessages: [user("and C?")] } }), 0, "a message waits");
  assert.equal(await quiet(DELIVERED, { outcome: "aborted" }), 0);
  const wrapped = (args: unknown) => [user("Go"), reply(call("wrap_up", args)), result("wrap_up"), reply(say("Done. Which next?"))];
  assert.equal(await quiet(wrapped({ todo: "Look at it" })), 0);
  assert.equal(await quiet(wrapped({ todo: "Look at it ".repeat(20) })), 1, "a line the server refuses is on no task");
  assert.equal(await quiet(wrapped({ replies: [{ label: "A" }] })), 1, "quick replies alone do not say whether anything is held up");
});

test("where the work stands is read also of a turn that said whose move it is, with the summary from before it", async () => {
  const wrapped = [user("Go"), reply(call("wrap_up", { todo: "Look at it" })), result("wrap_up"), reply(say("PR #12 is open."))];
  const answer = "STANDS: done\nLINE: Open\nSUMMARY: PR #12 is open; the docs are still to do.";
  const task = { unsaid: true, summarized: false, title: "Fix the export", summary: "The cause is found; the docs are still to do." };
  const todo = harness(answer, task);
  await todo.run(wrapped);
  assert.deepEqual(todo.sent, [{ summary: "PR #12 is open; the docs are still to do." }], "its own to-do line stays the word on whose move it is");
  assert.ok(todo.asked[0]!.includes("The cause is found"), "what still holds of the earlier one can be kept");

  const both = harness(answer, task);
  await both.run(DELIVERED);
  assert.deepEqual(both.sent, [{ stands: "done", line: "Open", summary: "PR #12 is open; the docs are still to do." }]);
  assert.equal(both.asked.length, 1, "one request for both");

  // A question answered on the side: the summary on the task stays.
  const same = harness("STANDS: unclear\nSUMMARY: same", task);
  await same.run(DELIVERED);
  assert.deepEqual(same.sent, []);
  // Closed by a wrap_up in the reply's own message; and a message that came while it was read, with which the run goes on.
  const closed = harness(answer, task);
  await closed.run([user("Go"), reply(say("PR #12 is open."), call("wrap_up", { todo: "Look at it" })), result("wrap_up")]);
  assert.deepEqual(closed.sent, [{ summary: "PR #12 is open; the docs are still to do." }]);
  const goesOn = harness(answer, task);
  goesOn.waiting.push(user("And the docs"));
  await goesOn.run(DELIVERED);
  assert.deepEqual([goesOn.asked.length, goesOn.sent], [1, []]);
  assert.deepEqual(["SUMMARY: Same.", 'SUMMARY: "same"', "SUMMARY: 「same」", "STANDS: done"].map(parseSummary), [undefined, undefined, undefined, undefined]);
  assert.equal(parseSummary("**SUMMARY:** Same cause in both; PR #12 is open"), "Same cause in both; PR #12 is open");
});

test("an answer that cannot be read, or none, says nothing; the run settles", async () => {
  for (const answer of ["It is done.", "STANDS: person", "STANDS: maybe\nLINE: x", "STANDS: unclear\nLINE: x", new Error("socket hang up")]) {
    const h = harness(answer);
    assert.equal(await h.run(DELIVERED), undefined);
    assert.deepEqual(h.sent, [], String(answer));
  }
  assert.deepEqual(parseStanding("**STANDS:** Others\n**LINE:** Dana：批准改动"), { stands: "others", line: "Dana：批准改动" });
});
