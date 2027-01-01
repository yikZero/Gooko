// What is streaming now, as ordered parts (`LiveDraft.parts`, src/shared/draft-parts.ts), for the apps that still follow
// a conversation by its `live` events: the server's draft for snapshots, in which a running tool stays where it started.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentEvent } from "../src/agent/channel.ts";
import { extensionErrorEntry, fitDraft, fitUnsent, projectLiveEvent, reduceLiveDraft, reduceRetryStatus } from "../src/conversation-fit.ts";
import { toPublicQueue } from "../src/conversation-queue.ts";
import type { DraftPart, LiveDraft } from "../src/protocol.ts";
import { normalizeAskQuestions } from "../src/shared/ask-questions.ts";
import { runningParts, streamedParts } from "../src/shared/draft-parts.ts";
import { toolStepOf } from "../src/shared/tool-step.ts";

const raw = (event: unknown) => event as AgentEvent;
const start = raw({ type: "message_start", message: { role: "assistant" } });
const update = (type: string, contentIndex: number, rest: { delta?: string; content?: string } = {}) =>
  raw({ type: "message_update", assistantMessageEvent: { type, contentIndex, ...rest } });
const toolStart = (toolCallId: string, toolName = "bash", args: unknown = { command: "pnpm test" }) =>
  raw({ type: "tool_execution_start", toolCallId, toolName, args });
const toolPrints = (toolCallId: string, line: string) =>
  raw({ type: "tool_execution_update", toolCallId, toolName: "bash", args: {}, partialResult: { content: [{ type: "text", text: line }] } });
const toolEnd = (toolCallId: string) => raw({ type: "tool_execution_end", toolCallId, toolName: "bash", result: { content: [] }, isError: false });

/** The parts without the clock: each side stamps a tool's start itself. */
const shape = (parts: readonly DraftPart[]) => parts.map((part) => (part.type === "tool_call" ? { ...part, startedAt: 0 } : part));
const tool = (callId: string, name = "bash", args: unknown = { command: "pnpm test" }, tail?: string) => ({
  type: "tool_call",
  callId,
  name,
  args,
  step: toolStepOf(name, args),
  startedAt: 0,
  ...(tail ? { tail } : {}),
});

test("the draft's parts are in the order things happened, and a running tool stays where it started", () => {
  let draft: LiveDraft = { parts: [] };
  const feed = (...events: AgentEvent[]) => {
    for (const event of events) draft = reduceLiveDraft(draft, event);
  };

  feed(
    start,
    update("thinking_delta", 0, { delta: "Tests " }),
    update("thinking_delta", 0, { delta: "first." }),
    update("thinking_end", 0, { content: "Tests first." }),
  );
  // The message's block 1 is a tool call being written (not streamed): the text after it is block 2.
  feed(update("text_delta", 2, { delta: "Running them" }));
  assert.deepEqual(draft.parts, [
    { type: "thinking", text: "Tests first.", done: true },
    { type: "text", text: "" },
    { type: "text", text: "Running them" },
  ]);

  // A tool that starts before the message is stored comes after what was written, not before it.
  feed(toolStart("c1"));
  assert.deepEqual(shape(draft.parts), [
    { type: "thinking", text: "Tests first.", done: true },
    { type: "text", text: "" },
    { type: "text", text: "Running them" },
    tool("c1"),
  ]);

  // The message is stored: what was written goes, the running tool stays.
  draft = { parts: runningParts(draft.parts) };
  feed(toolPrints("c1", "ok 3 - pairing"), toolStart("c2", "read", { path: "a.ts" }));
  assert.deepEqual(shape(draft.parts), [tool("c1", "bash", { command: "pnpm test" }, "ok 3 - pairing"), tool("c2", "read", { path: "a.ts" })]);

  // The next message streams while both still run: its blocks are counted without them and come after them.
  const [first, second] = draft.parts;
  feed(start, update("thinking_delta", 0, { delta: "Mean" }), update("thinking_delta", 0, { delta: "while." }));
  assert.deepEqual(shape(draft.parts), [
    tool("c1", "bash", { command: "pnpm test" }, "ok 3 - pairing"),
    tool("c2", "read", { path: "a.ts" }),
    { type: "thinking", text: "Meanwhile." },
  ]);
  // A streamed character changes only the part it belongs to.
  assert.equal(draft.parts[0], first);
  assert.equal(draft.parts[1], second);

  // A tool that ends leaves the rest in place; one that is not running changes nothing.
  feed(toolEnd("c1"));
  assert.deepEqual(shape(draft.parts), [tool("c2", "read", { path: "a.ts" }), { type: "thinking", text: "Meanwhile." }]);
  const before = draft;
  feed(toolEnd("c1"), toolPrints("c9", "nothing"));
  assert.equal(draft, before);
  feed(update("text_delta", 1, { delta: "Done." }));
  assert.deepEqual(shape(draft.parts), [tool("c2", "read", { path: "a.ts" }), { type: "thinking", text: "Meanwhile." }, { type: "text", text: "Done." }]);
});

test("a block index that is none changes no draft and is sent to no client", () => {
  const parts: readonly DraftPart[] = [{ type: "text", text: "so far" }];
  for (const index of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 1e9, "0" as unknown as number]) {
    // Not one more part with each change, and no filling of the gap up to it.
    assert.equal(streamedParts(parts, index, "text", { delta: "x", ended: false }), parts, `index ${index}`);
    assert.equal(projectLiveEvent(update("text_delta", index, { delta: "x" })), undefined, `index ${index}`);
    assert.deepEqual(reduceLiveDraft({ parts }, update("text_delta", index, { delta: "x" })).parts, parts, `index ${index}`);
  }
  assert.deepEqual(streamedParts(parts, 2, "text", { delta: "x", ended: false }), [parts[0], { type: "text", text: "" }, { type: "text", text: "x" }]);
});

test("what is cut for the wire never ends or starts on half of an emoji: a lone half is not JSON an iOS app can read", () => {
  const whole = (value: unknown) =>
    assert.ok(JSON.stringify(value).isWellFormed() && !/\\ud[89a-f][0-9a-f]{2}/i.test(JSON.stringify(value)), JSON.stringify(value).slice(0, 80));
  // Every place the cut can fall on, one character apart.
  for (let pad = 0; pad < 4; pad += 1) {
    const long = (length: number) => `${"x".repeat(pad)}${"😀".repeat(Math.ceil(length / 2) + 4)}`;
    // What streams, in a snapshot: the end of the text is kept.
    const streamed = fitDraft({ parts: [{ type: "text", text: long(256 * 1024) }] }).parts[0];
    assert.ok(streamed?.type === "text" && streamed.text.length <= 256 * 1024 + 2);
    whole(streamed);
    whole(fitUnsent([{ id: "k1", mode: "follow_up", text: long(64 * 1024), createdAt: 0 }]));
    whole(reduceRetryStatus(undefined, { type: "auto_retry_start", attempt: 1, maxAttempts: 3, delayMs: 1, errorMessage: long(2000) } as never));
    whole(extensionErrorEntry({ type: "extension_error", extensionPath: long(1024), event: long(128), error: long(2000) }));
    whole(toPublicQueue([{ id: "q1", mode: "followUp", text: long(8000) } as never]));
    whole(normalizeAskQuestions("c1", [{ question: long(400), header: long(40), options: [{ label: long(80), description: long(200) }, { label: "b" }] }]));
  }
});
