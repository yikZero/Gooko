// Real Pi E2E for the reading of a session's closing message (extensions/task-standing.ts) through Pi's own
// `agent_before_settle`: the server gets whose move it is and where the work stands before the run settles, only its cost is stored, and a run the
// settle check sends back to work is read once, at its real end. The scripted provider answers by `[STANDS:<stand>]`.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClientContext } from "../../src/protocol.ts";
import { savePersonSettings } from "../../src/settings.ts";
import { isAnswered } from "../../src/shared/live-turn.ts";
import { facts, NOTHING, type TurnView, take } from "../turn-reader.ts";
import { realPi } from "./harness.ts";

async function session(name: string, checks: boolean) {
  const asked: { method: string; input: Record<string, unknown> }[] = [];
  const pi = await realPi(name, [], {
    hooks: () => ({
      dialog: async (_row, method, input) => {
        if (method === "settle_check") return { enabled: checks };
        if (method !== "own_task_standing") return null;
        asked.push({ method, input: input as Record<string, unknown> });
        return { unsaid: true, summarized: false, title: "Write the notes" };
      },
    }),
  });
  return { pi, read: () => asked.map(({ input }) => input).filter((input) => "stands" in input) };
}

for (const checks of [false, true]) {
  test(`real Pi E2E task standing: read once, at the run's end${checks ? ", after the settle check sent it back to work" : ""}`, {
    timeout: 90_000,
  }, async () => {
    const { pi, read } = await session(`standing-${checks}`, checks);
    try {
      const message = `[TOOLJSON:write:{"path":"notes.txt","content":"hello\\n"}] [SETTLE:concern] [STANDS:person]`;
      assert.equal((await pi.host.command("s1", pi.conv, { type: "prompt", message })).t, "ack");
      await pi.until(() => pi.live("agent_settled").length > 0, "the run to settle");
      assert.deepEqual(read(), [{ stands: "person", line: "Check the notes", summary: "The notes are written" }], "known by the time it has settled");
      const kinds = () =>
        pi.store.entries(pi.conv, 500).flatMap((row) => ((row.entry as { type?: string }).type === "usage" ? [(row.entry as { kind: string }).kind] : []));
      await pi.until(() => kinds().includes("task-standing"), "its cost to be stored");
      assert.deepEqual(kinds(), checks ? ["settle-check", "task-standing"] : ["task-standing"]);
      assert.equal(pi.shape().filter((shape) => shape === "message:user").length, 1, "nothing is said in the conversation for it");
      assert.equal(pi.shape().at(-1), "usage:", "and the reply stays its last message");
    } finally {
      await pi.close();
    }
  });
}

test("real Pi E2E task standing: for its person the turn is over with its answer, and a message of theirs does not wait for the reading", {
  timeout: 90_000,
}, async () => {
  const { pi, read } = await session("standing-late", false);
  // What they send while a turn runs waits for its end: this is none of that.
  savePersonSettings(pi, pi.store.accounts.owner().id, { midTurn: "follow_up" });
  const waited: string[] = [];
  let view: TurnView = take(NOTHING, pi.host.snapshot(pi.conv, undefined, true));
  const answered = Promise.withResolvers<void>();
  const unwatch = pi.host.watchConversation(
    pi.conv,
    (frame) => {
      view = take(view, frame);
      if (frame.t === "dock") waited.push(...[...frame.dock.queue, ...frame.dock.handoff].map((m) => `${m.mode}:${m.text}`));
      if (isAnswered(view.turn ?? undefined)) answered.resolve();
    },
    true,
  );
  try {
    assert.equal((await pi.host.command("s1", pi.conv, { type: "prompt", message: "First. [STANDS:late]" })).t, "ack");
    await answered.promise;
    assert.equal(pi.shape().at(-1), "message:assistant");
    assert.equal(pi.host.isRunning(pi.conv), true, "its closing message is being read");
    let hasEnded = false;
    const ended = pi.host.answeredEnds(pi.conv)?.then(() => (hasEnded = true));
    assert.ok(ended);

    const sentAt = Date.now();
    assert.equal((await pi.host.command("s2", pi.conv, { type: "prompt", message: "Second. [STANDS:done]" }, { language: "en" } as ClientContext)).t, "ack");
    await pi.until(() => pi.shape().filter((one) => one === "message:assistant").length === 2, "its answer");
    assert.ok(Date.now() - sentAt < 5_000, "the reading would have taken 20 s");
    assert.ok(waited.length > 0 && !waited.some((m) => m.startsWith("follow_up")), `it stands at the end of the conversation all along: ${waited}`);
    await ended;
    assert.ok(hasEnded);
    await pi.until(() => pi.live("agent_settled").length > 0 && !pi.host.isRunning(pi.conv), "the run to settle");
    assert.deepEqual(
      read().map(({ stands }) => stands),
      ["done"],
      "the first was given up, and the last is read",
    );
    const turns = facts(view).turns.map(({ items }) => items.length > 0);
    assert.deepEqual(turns, [true, true], "two turns, the first one whole");
  } finally {
    unwatch();
    await pi.close();
  }
});
