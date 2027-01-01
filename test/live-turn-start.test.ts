// From when a turn goes on for the apps, what its clock counts from, and until when. The bug: after a long pause a message
// took seconds to be stored (the agent starting again, memory recall), and meanwhile the turn counted from the newest
// stored message, the one hours before: "Working 7h 28m" for a message just sent, then back to 0s.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { beginStartingRun, finishSettlingRun, onRunAgentSettled, onRunAgentStart, takeActiveRunForExit } from "../src/conversation-runs.ts";
import { createRuntime } from "../src/conversation-runtime.ts";
import { TurnTeller } from "../src/turn-live.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore } from "./helpers.ts";

const HOURS_AGO = 1_000_000;
const RUN = HOURS_AGO + 8 * 3_600_000;

function lab(name: string) {
  const dir = scratch(name);
  const store = testStore(join(dir, "app.sqlite"));
  const id = "s1";
  store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id, kind: "session", cwd: dir, title: "One", status: "ready" });
  const runtime = createRuntime(id, false);
  const teller = new TurnTeller(testHome(dir), store, () => {});
  let last = 0;
  return {
    store,
    runtime,
    say(role: "user" | "assistant", at: number) {
      last += 1;
      const message =
        role === "user" ? { role, content: "hi", timestamp: at } : { role, content: [{ type: "text", text: "hi" }], stopReason: "stop", timestamp: at };
      store.appendEntries(id, [{ type: "message", id: `e${last}`, parentId: null, timestamp: new Date(at).toISOString(), message } as never]);
    },
    /** What no app shows, as an extension keeps beside the conversation. */
    keep() {
      last += 1;
      store.appendEntries(id, [
        { type: "custom", id: `e${last}`, parentId: null, timestamp: new Date().toISOString(), customType: "gooko_cache", data: {} } as never,
      ]);
    },
    /** As the apps are told of it now. */
    turn() {
      teller.say(runtime);
      return runtime.turnFeed.turn;
    },
  };
}

test("a turn goes on from the moment its run opens, and counts from its own message once that is stored", () => {
  const { store, runtime, say, turn } = lab("turn-started");
  say("user", HOURS_AGO);
  say("assistant", HOURS_AGO + 9_000);
  assert.equal(turn(), undefined, "nothing runs");

  const run = beginStartingRun(runtime.runs, "prompt", 2)!;
  assert.deepEqual([turn()?.now.is, turn()?.id, turn()?.clock], ["starting", undefined, { ms: 0 }], "not from the turn before");
  onRunAgentStart(runtime.runs, 2);
  say("user", run.startedAt + 400);
  assert.deepEqual([turn()?.id, turn()?.clock], ["e3", { since: run.startedAt + 400 }]);
  say("assistant", run.startedAt + 5_000);
  assert.deepEqual(turn()?.clock, { since: run.startedAt + 400 });
  say("user", run.startedAt + 60_000);
  assert.deepEqual([turn()?.id, turn()?.clock], ["e5", { since: run.startedAt + 60_000 }], "a message queued during the run begins the next turn in it");

  takeActiveRunForExit(runtime.runs);
  assert.equal(turn(), undefined);
  store.close();
});

// The bug: a cache was refreshed as the message was taken, and what the agent keeps of that made the turn before go on
// again for a moment, with its own clock.
test("something hidden that is stored before the message does not make the turn before go on", () => {
  const { store, runtime, say, keep, turn } = lab("turn-hidden");
  say("user", HOURS_AGO);
  say("assistant", HOURS_AGO + 9_000);
  const run = beginStartingRun(runtime.runs, "prompt", 2)!;
  keep();
  assert.deepEqual([turn()?.now.is, turn()?.id, turn()?.after, turn()?.clock], ["starting", undefined, undefined, { ms: 0 }]);
  onRunAgentStart(runtime.runs, 3);
  say("user", run.startedAt + 400);
  assert.deepEqual([turn()?.id, turn()?.clock], ["e4", { since: run.startedAt + 400 }]);
  store.close();
});

// The bug: a compaction that began right after the answer said "no turn" before the answer was stored, and the apps, which
// drop what was streamed at that word, showed the conversation without its newest answer for a moment.
test("a turn that ended goes on for the apps until its answer is stored, also when the next message opens its run meanwhile", () => {
  const { store, runtime, say, turn } = lab("turn-being-stored");
  beginStartingRun(runtime.runs, "prompt", 0, "r1", RUN);
  say("user", RUN);
  onRunAgentStart(runtime.runs, 0);
  const run = onRunAgentSettled(runtime.runs)!;
  runtime.process = "compacting";
  assert.equal(turn()?.id, "e1", "its answer is still to be stored");
  say("assistant", RUN + 2_000);
  run.synced = true;
  assert.equal(turn(), undefined);
  const next = beginStartingRun(runtime.runs, "prompt", 2, "r2", RUN + 3_000)!;
  assert.deepEqual([turn()?.now.is, turn()?.id], ["starting", undefined]);
  onRunAgentStart(runtime.runs, 2);
  say("user", next.startedAt);
  finishSettlingRun(runtime.runs, "r1");
  assert.equal(turn()?.id, "e3");
  takeActiveRunForExit(runtime.runs);
  assert.equal(turn(), undefined);
  store.close();
});
