// What an agent says of its turn is told once the entries it goes with are stored (src/turn-live.ts). Here they come late,
// never, or cannot be stored: the turn must go on for who watches it, without asking for them over and over.
import assert from "node:assert/strict";
import { describe, type TestContext, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { AgentProcess } from "../../src/agent/process.ts";
import { FileProjectionScanner } from "../../src/files/projection.ts";
import type { RealPi } from "./harness.ts";
import { type Played, playScene, SCENES, strayIn } from "./turn-scenes.ts";

type Answer = { readonly entries: readonly { readonly id: string; readonly type: string; readonly message?: { readonly role: string } }[] };
const scene = (name: string) => SCENES.find((one) => one.name === name)!;
const last = ({ frames }: Played) => frames.at(-1)!.facts;

/** Counts what is asked of the agent for its entries, and has `change` do something to each answer. */
function syncs(t: TestContext, change: (answer: Answer, nth: number) => Promise<Answer> | Answer = (answer) => answer) {
  const call = AgentProcess.prototype.call as (this: AgentProcess, command: { type: string }, ...rest: unknown[]) => Promise<unknown>;
  const count = { asked: 0 };
  t.mock.method(AgentProcess.prototype, "call", async function (this: AgentProcess, command: { type: string }, ...rest: unknown[]) {
    const answer = await call.call(this, command, ...rest);
    if (command.type !== "get_entries") return answer;
    count.asked += 1;
    return change(answer as Answer, count.asked);
  } as never);
  return count;
}

describe("a turn whose entries are slow, or are never stored", () => {
  for (const name of ["usual", "parallel", "retry", "organize", "steer", "stop-step", "died", "died-writing"]) {
    test(`${name}, each time slow to store: nothing is told ahead of its entries`, { timeout: 60_000 }, async (t) => {
      syncs(t, async (answer, nth) => {
        await sleep(200 + ((nth * 97) % 250));
        return answer;
      });
      const played = await playScene(scene(name));
      assert.equal(played.watch.problems.join("\n"), "");
      assert.equal(played.watch.nows.at(-1), "-");
    });
  }

  for (const [times, title] of [
    [1, "once: it is tried again, and nobody notices"],
    [2, "twice in a row: the turn goes on without them, and has them when they can be"],
    [6, "for most of a turn: the turn goes on, and asks no more often"],
  ] as const) {
    test(`the disk is full ${title}`, { timeout: 60_000 }, async (t) => {
      const count = syncs(t);
      const first = ({ store }: RealPi) => {
        const append = store.appendEntries.bind(store);
        let calls = 0;
        t.mock.method(store, "appendEntries", (...args: Parameters<typeof append>) => {
          // The first stores the message.
          calls += 1;
          if (calls > 1 && calls <= 1 + times) throw new Error("database or disk is full");
          return append(...args);
        });
      };
      const played = await playScene(scene("usual"), { first });
      assert.equal(strayIn(played.watch.nows.slice(1), scene("usual").goes), undefined);
      assert.deepEqual(
        last(played)
          .turns.at(-1)!
          .items.map(({ is }) => is),
        ["asked", "thinking", "text", "step", "thinking", "text"],
      );
      if (times === 1) assert.equal(played.watch.problems.join("\n"), "");
      assert.ok(count.asked < 30, `${count.asked} times asked`);
    });
  }

  for (const name of ["usual", "died", "died-writing"]) {
    test(`${name}, each time with files to look for before it is told: what the next agent says waits for entries of its own`, {
      timeout: 60_000,
    }, async (t) => {
      const prescan = FileProjectionScanner.prototype.prescan;
      t.mock.method(FileProjectionScanner.prototype, "prescan", async function (this: FileProjectionScanner, ...args: Parameters<typeof prescan>) {
        await prescan.apply(this, args);
        await sleep(600);
      });
      const played = await playScene(scene(name));
      assert.equal(played.watch.problems.join("\n"), "");
      assert.equal(played.watch.nows.at(-1), "-");
    });
  }

  test("what is stored cannot be told: who watches gets the conversation anew, and the turn goes on", { timeout: 60_000 }, async (t) => {
    let calls = 0;
    t.mock.method(FileProjectionScanner.prototype, "prescan", async () => {
      calls += 1;
      if (calls % 2 === 0) throw new Error("no such folder");
    });
    const played = await playScene(scene("died"));
    assert.equal(played.watch.problems.join("\n"), "");
    assert.equal(played.watch.nows.at(-1), "-");
  });

  test("an entry of its never comes: the turn goes on, and asks no more often than with it", { timeout: 60_000 }, async (t) => {
    const usual = syncs(t);
    await playScene(scene("usual"));
    t.mock.restoreAll();
    const count = syncs(t, (answer) => ({ ...answer, entries: answer.entries.filter(({ message }) => message?.role !== "toolResult") }));
    const played = await playScene(scene("usual"));
    assert.equal(strayIn(played.watch.nows.slice(1), scene("usual").goes), undefined);
    assert.ok(count.asked <= usual.asked + 2, `${count.asked} times asked, ${usual.asked} with it`);
  });
});
