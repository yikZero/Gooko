// Real Pi E2E for the reading of a session's closing message (extensions/task-standing.ts) through Pi's own
// `agent_before_settle`: the server gets whose move it is and where the work stands before the run settles, only its cost is stored, and a run the
// settle check sends back to work is read once, at its real end. The scripted provider answers by `[STANDS:<stand>]`.
import assert from "node:assert/strict";
import { test } from "node:test";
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
