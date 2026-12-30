import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { joinWordlessTurns } from "../apps/desktop/src/views/conversation/joinTurns.ts";
import type { ProjectedEntry } from "../src/protocol.ts";

type Assistant = Extract<ProjectedEntry, { kind: "assistant" }>;
type Result = Extract<ProjectedEntry, { kind: "tool_result" }>;
type Item = Parameters<typeof joinWordlessTurns<{ kind: "user" | "trigger"; id: string }>>[0][number];

const call = (id: string, name = "bash") => ({ type: "tool_call", callId: id, name, args: {}, step: { verb: "run", target: id } });
const turn = (id: string, parts: unknown[], more: Partial<Assistant> = {}): Item => ({
  kind: "assistant",
  id,
  entries: [{ seq: 1, id: `${id}-m`, kind: "assistant", parts, ...more } as unknown as Assistant],
});
const user = (id: string): Item => ({ kind: "user", id });
const results = new Map(["c1", "c2"].map((id) => [id, { kind: "tool_result", callId: id, turnMs: 10_000 } as unknown as Result]));
const answer = turn("a2", [{ type: "text", text: "Done." }], { turnMs: 5000 });
const shape = (items: Item[], watched: string[] = []) =>
  joinWordlessTurns(items, results, new Set(watched)).map((item) =>
    item.kind === "assistant" && "entries" in item ? item.entries.map((e) => e.id).join("+") : item.id,
  );

describe("a turn written into before it said anything", () => {
  it("goes under the reply that came, with the time it took, through more than one", () => {
    assert.deepEqual(shape([user("u1"), turn("a0", [call("c1")]), user("u2"), turn("a1", [call("c2")]), user("u3"), answer]), [
      "u1",
      "u2",
      "u3",
      "a0-m+a1-m+a2-m",
    ]);
    const [, joined] = joinWordlessTurns([turn("a1", [call("c1")]), user("u2"), answer], results, new Set());
    assert.ok(joined?.kind === "assistant" && "earlierMs" in joined);
    assert.deepEqual([joined.id, joined.earlierMs], ["a2", 10_000]);
  });

  it("stays where it is when it said, asked or left something, or was watched", () => {
    const apart = (first: Item, watched: string[] = []) => assert.deepEqual(shape([first, user("u2"), answer], watched), ["a1-m", "u2", "a2-m"]);
    apart(turn("a1", [{ type: "text", text: "Looking." }, call("c1")]));
    apart(turn("a1", [call("c1", "ask_user")]));
    apart(turn("a1", [call("no-result")]));
    apart(turn("a1", [call("c1")], { stop: { kind: "aborted" } } as Partial<Assistant>));
    apart(turn("a1", [call("c1")]), ["a1-m"]);
    assert.deepEqual(shape([turn("a1", [call("c1")]), { kind: "trigger", id: "t" }, answer]), ["a1-m", "t", "a2-m"]);
  });
});
