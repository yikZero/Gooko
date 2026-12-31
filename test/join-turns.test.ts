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
const names = (items: ReturnType<typeof joinWordlessTurns<{ kind: "user" | "trigger"; id: string }>>) =>
  items.map((item) => ("entries" in item ? item.entries.map((e) => e.id).join("+") : item.id));
const shape = (items: Item[]) => names(joinWordlessTurns(items, results, new Map()));

describe("a turn written into before it said anything", () => {
  it("goes under the reply that came, with the time it took, through more than one", () => {
    const items = joinWordlessTurns([user("u1"), turn("a0", [call("c1")]), user("u2"), turn("a1", [call("c2")]), user("u3"), answer], results, new Map());
    assert.deepEqual(names(items), ["u1", "u2", "u3", "a0-m+a1-m+a2-m"]);
    const joined = items.at(-1);
    assert.ok(joined && "entries" in joined);
    assert.deepEqual([joined.id, joined.earlierMs], ["a2", 20_000]);
  });

  it("takes the compactions on its way along, in order", () => {
    const organized = (id: string) => [{ seq: 1, id, kind: "compaction", summary: "" }] as const;
    const items = joinWordlessTurns(
      [{ ...turn("a1", [call("c1")]), compactions: organized("k1") } as Item, user("u2"), { ...answer, compactions: organized("k2") } as Item],
      results,
      new Map(),
    );
    const joined = items.at(-1);
    assert.deepEqual(joined && "compactions" in joined && joined.compactions?.map(({ id }) => id), ["k1", "k2"]);
  });

  it("stays where it is when it said, asked or left something, or something else woke it", () => {
    const apart = (first: Item) => assert.deepEqual(shape([first, user("u2"), answer]), ["a1-m", "u2", "a2-m"]);
    apart(turn("a1", [{ type: "text", text: "Looking." }, call("c1")]));
    apart(turn("a1", [call("c1", "ask_user")]));
    apart(turn("a1", [call("no-result")]));
    apart(turn("a1", []));
    apart(turn("a1", [call("c1")], { stop: { kind: "aborted" } } as Partial<Assistant>));
    assert.deepEqual(shape([turn("a1", [call("c1")]), { kind: "trigger", id: "t" }, answer]), ["a1-m", "t", "a2-m"]);
    assert.deepEqual(shape([{ kind: "trigger", id: "t" }, turn("a1", [call("c1")]), user("u2"), answer]), ["t", "a1-m", "u2", "a2-m"]);
  });

  it("changes nothing on screen: not the newest turn as a reply comes, nor a reply as an older page brings the turn before it", () => {
    const first = turn("a1", [call("c1")]);
    const all = [first, user("u2"), answer];
    const drawn = (...steps: Item[][]) => {
      const places = new Map<string, string>();
      return steps.map((items) => names(joinWordlessTurns(items, results, places))).at(-1);
    };
    const apart = ["a1-m", "u2", "a2-m"];
    assert.deepEqual(drawn([first], all, all), apart);
    assert.deepEqual(drawn([user("u2"), answer], all, all), apart);
    assert.deepEqual(drawn(all, all, [...all, user("u3")]), ["u2", "a1-m+a2-m", ...["u3"]], "joined once, it stays so");
    // Two of them joined, the newest on screen: the reply does not take them out of their row.
    const two = [first, user("u2"), turn("a3", [call("c2")])];
    assert.deepEqual(drawn(two, [...two, user("u3"), answer]), ["u2", "a1-m+a3-m", "u3", "a2-m"]);
  });
});
