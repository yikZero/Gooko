// What a turn did, as the desktop app shows it: what was said, one line under each thing said for the steps that came of
// it, and what of it stands once the turn is over (apps/desktop/src/turnWork.ts).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ProcessStep, TurnSegment } from "../apps/desktop/src/turnAssembly.ts";
import {
  answerLast,
  asBefore,
  foldedTurn,
  nowLine,
  standingSteps,
  type ToolStep,
  type WorkGroup,
  withoutOpenThought,
  workGroups,
} from "../apps/desktop/src/turnWork.ts";
import type { LiveTurn, NowIs } from "../src/shared/live-turn.ts";

const T0 = 1_700_000_000_000;
const tool = (key: string, over: Partial<ToolStep> = {}): ToolStep => ({
  kind: "tool",
  key,
  id: key,
  name: "bash",
  args: {},
  label: { verb: "say", target: key, activity: "command" },
  status: "success",
  ...over,
});
const thinking = (text: string): ProcessStep => ({ kind: "thinking", key: `th-${text}`, text });
/** A string is something said. */
const turn = (...parts: readonly (string | ProcessStep[])[]): TurnSegment[] =>
  parts.map((part, at) => (typeof part === "string" ? { kind: "text", key: `txt-${at}`, text: part } : { kind: "process", key: `proc-${at}`, steps: part }));
const outline = (groups: readonly WorkGroup[]) => groups.map(({ words, steps }) => [words?.text, ...steps.map((step) => step.key)]);
const keys = (steps: readonly ProcessStep[]) => steps.map((step) => step.key);

describe("a turn as what was said and what was done for it", () => {
  it("puts the steps under the words before them; the first have none", () => {
    const groups = workGroups(turn([tool("a")], "Looking.", [tool("b"), tool("c")], "Done."));
    assert.deepEqual(outline(groups), [[undefined, "a"], ["Looking.", "b", "c"], ["Done."]]);
  });

  it("begins another group after an answered card, so that it stands between what was asked and what came of it", () => {
    const groups = workGroups(turn("Which one?", [tool("a")], [tool("b")]), [2]);
    assert.deepEqual(outline(groups), [
      ["Which one?", "a"],
      [undefined, "b"],
    ]);
  });

  it("leaves out a tool that was only looked up, unless it is the step the turn is on", () => {
    const lookup = (key: string) => tool(key, { label: { verb: "findTool", minor: true, activity: "generic" } });
    assert.deepEqual(outline(workGroups(turn([lookup("a"), tool("b")], "So.", [lookup("c")]))), [
      [undefined, "b"],
      ["So.", "c"],
    ]);
  });

  it("gives what has not changed as the very same objects: only the rest is drawn again with each letter", () => {
    const at = (text: string) => workGroups(turn([tool("a")], "Looking.", [tool("b")], text));
    const before = at("Do");
    const next = asBefore(before, at("Done."));
    assert.deepEqual([next[0] === before[0], next[1] === before[1], next[2] === before[2]], [true, true, false]);
    assert.equal(next[2]!.words?.text, "Done.");
  });
});

describe("what stands of a turn", () => {
  it("has no line for a thought that led to nothing, unless it is the last there is", () => {
    const [first, last] = workGroups(turn("One.", [thinking("so")], "Two.", [thinking("and")]));
    assert.deepEqual(keys(standingSteps(first!, false)), []);
    assert.deepEqual(keys(standingSteps(last!, true)), ["th-and"]);
  });

  it("leaves what is thought now to the line of what the turn is at, which has it until a step comes of it", () => {
    const [group] = workGroups(turn([tool("a"), thinking("next")]));
    assert.deepEqual(keys(withoutOpenThought(group!).steps), ["a"]);
  });

  it("keeps the answer once it is over, and the last words of one that gave way; of one that was stopped the head says it", () => {
    const groups = workGroups(turn([tool("a")], "Looking.", [tool("b")], "Done."));
    assert.deepEqual(foldedTurn(groups, { from: "txt-3", done: true }, false), { hasWork: true, kept: "txt-3", answered: true });
    assert.deepEqual(foldedTurn(groups, { from: "txt-1", done: false }, false), { hasWork: true, kept: "txt-1", answered: false });
    assert.deepEqual(foldedTurn(groups, { from: "txt-1", done: false }, true), { hasWork: true, answered: false });
  });

  it("has no head for words alone, nor for that the memory was organized after them, which goes before the answer", () => {
    const organized: ProcessStep = { kind: "organized", key: "o", summary: "" };
    const groups = workGroups(turn("All green.", [organized]));
    assert.equal(foldedTurn(groups, { from: "txt-0", done: true }, false).hasWork, false);
    assert.deepEqual(outline(answerLast(groups, "txt-0")), [[undefined, "o"], ["All green."]]);
  });
});

describe("the line of what a turn is at", () => {
  const live = (now: NowIs, steps: LiveTurn["steps"] = {}): LiveTurn => ({ clock: { since: T0 }, now: { ...now, since: T0 }, steps });
  const group = (...steps: ProcessStep[]) => workGroups(turn(steps))[0];
  const at = (now: NowIs, ms: number, ...steps: ProcessStep[]) => nowLine(live(now), group(...steps), T0 + ms);

  it("is the last of the steps that run, and how many more do; one that waits for them is not at work", () => {
    const now: NowIs = { is: "working", calls: ["a", "b", "c"] };
    const all = group(...["a", "b", "c"].map((id) => tool(id, { status: "running" })));
    const said = (steps: LiveTurn["steps"]) => {
      const { line } = nowLine(live(now, steps), all, T0);
      return line?.is === "step" && [line.step.key, line.others];
    };
    assert.deepEqual(said({ a: { is: "runs" }, b: { is: "runs" }, c: { is: "waits" } }), ["b", 1]);
    assert.deepEqual(said({ a: { is: "runs" }, b: { is: "waits" }, c: { is: "waits" } }), ["a", 0]);
    assert.deepEqual(said({ a: { is: "waits" }, b: { is: "waits" }, c: { is: "waits" } }), ["a", 0], "the first is next");
  });

  it("stays the step before for a moment, then is that it thinks", () => {
    const soon = at({ is: "thinking" }, 100, tool("a"));
    assert.deepEqual([soon.line?.is, soon.changesIn], ["step", 400]);
    assert.deepEqual(at({ is: "thinking" }, 500, tool("a")), { line: { is: "thinking" } });
    assert.equal(at({ is: "thinking" }, 0).line?.is, "thinking", "nothing was done before");
  });

  it("names a step as soon as what is written of it says which", () => {
    const step = { verb: "say", target: "run the tests", activity: "test" } as const;
    assert.deepEqual(at({ is: "writing", callId: "b", name: "bash", step }, 0, tool("a")).line, { is: "writing", step });
    assert.equal(at({ is: "writing", callId: "b", name: "bash" }, 100, tool("a")).line?.is, "step");
  });

  it("is none where the words themselves or the head say it", () => {
    for (const now of [{ is: "saying", part: "x" }, { is: "asking", callId: "a" }, { is: "stopping" }, { is: "closing" }, { is: "starting" }] as const)
      assert.equal(at(now, 1000, tool("a")).line, undefined, now.is);
  });
});
