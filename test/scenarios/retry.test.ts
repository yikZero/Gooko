// The provider fails: which failures are tried again, what the person sees meanwhile, and what is left when it stays down.
import assert from "node:assert/strict";
import type { RetryStatus } from "../../src/protocol.ts";
import type { WireReply } from "../fixtures/mock-anthropic.ts";
import { idle, release, runs, settled, shown, started, stops, streamed, taken, waiting, waitingCall } from "./control.ts";
import { type Stage, scenario } from "./stage.ts";

const OVERLOADED: WireReply = { status: 529, error: { type: "overloaded_error", message: "Overloaded" } };
const BROKEN: WireReply = { status: 500, error: { type: "api_error", message: "Internal server error" } };
const LONG = (tag: string) => `${tag} ${"lorem ipsum dolor sit amet ".repeat(1500)}`;
const TOO_LONG: WireReply = { status: 400, error: { type: "invalid_request_error", message: "prompt is too long: 1213462 tokens > 1000000 maximum" } };

/** The retries an app was shown, each once, and whether it was told they are over. */
function retries(lab: Stage, id: string) {
  const states = lab.watch(id).flatMap((frame) => (frame.t === "state" ? [frame.state.retry] : []));
  const seen: Omit<RetryStatus, "at" | "delayMs">[] = [];
  for (const retry of states) if (retry && !seen.some((one) => one.attempt === retry.attempt)) seen.push(retry);
  return { seen, over: states.at(-1) === undefined };
}

const waitsToRetry = (lab: Stage, id: string) =>
  lab.until(() => lab.watch(id).findLast((frame) => frame.t === "state")?.state.retry !== undefined, "the wait to show");

for (const [name, failure] of [
  ["overloaded", OVERLOADED],
  ["server-error", BROKEN],
  ["rate-limited", { status: 429, error: { type: "rate_limit_error", message: "This request would exceed your rate limit" }, headers: { "retry-after": "1" } }],
  ["cut-mid-answer", { text: ["Half of an answer", ""], gapMs: 300, cut: true }],
  ["cut-after-thinking", { thinking: "Let me think", text: ["I will", ""], gapMs: 300, cut: true }],
] as const satisfies readonly (readonly [string, WireReply])[]) {
  scenario(`retry/${name}-then-fine`, {}, async (lab) => {
    const id = await lab.session();
    lab.plan(id, [failure, { text: "Here it is." }]);
    await lab.settles(id, () => lab.send(id, { type: "prompt", message: "try" }));
    const { seen, over } = retries(lab, id);
    assert.deepEqual(
      seen.map(({ attempt, maxAttempts }) => [attempt, maxAttempts]),
      [[1, 3]],
    );
    assert.ok(seen[0]?.errorMessage, "the person sees why");
    assert.ok(over);
    assert.equal(lab.requests(id).length, 2);
    await lab.settles(id, () => lab.send(id, { type: "prompt", message: "and on" }));
    assert.deepEqual(stops(lab, id), ["error", "end", "end"]);
    assert.deepEqual(shown(lab, id).slice(-3), ["assistant: Here it is.", "user: and on", "assistant: echo: and on"]);
  });
}

scenario("retry/when-the-provider-names-the-wait", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ status: 429, error: { type: "rate_limit_error", message: "Slow down" }, headers: { "retry-after": "4" } }, { text: "Here it is." }]);
  const at: number[] = [];
  const reply = lab.api.reply!;
  lab.api.reply = (request) => {
    at.push(Date.now());
    return reply(request);
  };
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "try" }));
  assert.ok(at[1]! - at[0]! >= 3_900, "not before the provider said");
});

// A subscription that is used up says so for hours: the failure is shown at once, not after tries that fail too.
scenario("retry/when-the-provider-names-a-long-wait", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ status: 429, error: { type: "rate_limit_error", message: "Used up" }, headers: { "retry-after": "7200" } }]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "try" }));
  assert.equal(lab.requests(id).length, 1);
  assert.deepEqual(retries(lab, id).seen, []);
  assert.deepEqual(stops(lab, id), ["error"]);
});

scenario("retry/twice-with-a-tool-before", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ calls: [waitingCall("once")] }, OVERLOADED, BROKEN, { text: "Done after all." }]);
  await lab.send(id, { type: "prompt", message: "run it" });
  await started(lab, id, "once");
  const before = lab.seen(id, "agent_settled");
  release(lab, id, "once");
  await settled(lab, id, before);
  assert.equal(runs(lab, id, "once"), 1, "the command is not run again");
  assert.deepEqual(
    retries(lab, id).seen.map((retry) => retry.attempt),
    [1, 2],
  );
  assert.equal(shown(lab, id).at(-1), "assistant: Done after all.");
});

scenario("retry/until-it-gives-up", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [OVERLOADED, OVERLOADED, OVERLOADED, OVERLOADED]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "try" }));
  assert.deepEqual(
    retries(lab, id).seen.map((retry) => retry.attempt),
    [1, 2, 3],
  );
  assert.ok(retries(lab, id).over, "nothing says that it still tries");
  assert.equal(lab.requests(id).length, 4);
  assert.equal(lab.store.conversation(id)?.unread, true);
  assert.deepEqual(stops(lab, id), ["error", "error", "error", "error"]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "again" }));
  assert.equal(stops(lab, id).at(-1), "end");
});

for (const [name, status, type, message] of [
  ["a-bad-request", 400, "invalid_request_error", "messages.0: not like this"],
  ["a-rejected-key", 401, "authentication_error", "invalid x-api-key"],
  ["a-forbidden-model", 403, "permission_error", "Your account may not use this model"],
  ["an-unknown-model", 404, "not_found_error", "model: claude-sonnet-5-5"],
  ["an-empty-account", 400, "invalid_request_error", "Your credit balance is too low to access the Anthropic API"],
] as const) {
  scenario(`retry/not-for-${name}`, {}, async (lab) => {
    const id = await lab.session();
    lab.plan(id, [{ status, error: { type, message } }]);
    await lab.settles(id, () => lab.send(id, { type: "prompt", message: "try" }));
    assert.equal(lab.requests(id).length, 1);
    assert.deepEqual(retries(lab, id).seen, []);
    const failure = lab.host.history(id, Number.MAX_SAFE_INTEGER, 10).at(-1);
    assert.ok(failure?.kind === "assistant" && failure.stop?.kind === "error" && failure.stop.message.includes(message), "the person sees why");
    await lab.settles(id, () => lab.send(id, { type: "prompt", message: "again" }));
    assert.deepEqual(stops(lab, id), ["error", "end"]);
  });
}

scenario("retry/messages-written-during-the-wait", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [OVERLOADED, { text: "Here it is." }, { text: "And that." }]);
  await lab.send(id, { type: "prompt", message: "try" });
  await waitsToRetry(lab, id);
  const before = lab.seen(id, "agent_settled");
  assert.equal(taken(await lab.send(id, { type: "follow_up", message: "later" })), "queued");
  assert.equal(taken(await lab.send(id, { type: "steer", message: "now" })), "steered");
  assert.deepEqual(waiting(lab, id), ["steer: now", "follow_up: later"]);
  await settled(lab, id, before);
  await idle(lab, id);
  assert.deepEqual(shown(lab, id), ["user: try", "assistant: ", "user: now", "assistant: Here it is.", "user: later", "assistant: And that."]);
});

scenario("retry/a-longer-answer-comes-after-half-of-one", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ text: ["One, ", "two", ""], gapMs: 200, cut: true }, { text: "One, two, three." }]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "count" }));
  assert.equal(streamed(lab, id), "One, twoOne, two, three.", "the second answer streams from its start");
  assert.equal(shown(lab, id).filter((line) => line.includes("One, two, three.")).length, 1);
});

scenario("retry/context-too-long-is-compacted", {}, async (lab) => {
  const id = await lab.session();
  for (const tag of ["ALPHA", "BRAVO", "CHARLIE"]) await lab.settles(id, () => lab.send(id, { type: "prompt", message: LONG(tag) }));
  lab.plan(id, [TOO_LONG, "## Goal\nLAB-SUMMARY what was said", { text: "Answered after all." }]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "one more thing" }));
  assert.ok(JSON.stringify(lab.requests(id).at(-1)?.body.messages).includes("LAB-SUMMARY"), "it goes on behind the summary");
  assert.ok(shown(lab, id).at(-1)?.includes("Answered after all."));
});

scenario("retry/context-still-too-long", {}, async (lab) => {
  const id = await lab.session();
  for (const tag of ["ALPHA", "BRAVO", "CHARLIE"]) await lab.settles(id, () => lab.send(id, { type: "prompt", message: LONG(tag) }));
  lab.plan(id, [TOO_LONG, "## Goal\nLAB-SUMMARY what was said", TOO_LONG]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "one more thing" }));
  assert.deepEqual(shown(lab, id).slice(-3), ["assistant: ", "compaction: ", "assistant: "], "it is compacted once, and not again and again");
  assert.deepEqual(stops(lab, id).slice(-2), ["error", "error"]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "and now?" }));
  assert.equal(stops(lab, id).at(-1), "end");
});

// There is nothing to compact in a conversation this short.
scenario("retry/one-message-too-long", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [TOO_LONG]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "a very long one" }));
  assert.equal(lab.requests(id).length, 1);
  assert.deepEqual(stops(lab, id), ["error"]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "a short one" }));
  assert.equal(stops(lab, id).at(-1), "end");
});
