// What a turn did, as the desktop app shows it: what was said, the steps that came of each, and what of it stands in the
// open (apps/desktop/src/turnWork.ts).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ProcessStep, TurnSegment } from "../apps/desktop/src/turnAssembly.ts";
import { foldedWhileLive } from "../apps/desktop/src/turnFolding.ts";
import {
  answeredGroups,
  lineIds,
  nowAt,
  runRows,
  standingAtWork,
  type ToolStep,
  thoughtLine,
  type WorkGroup,
  workGroups,
  workItems,
} from "../apps/desktop/src/turnWork.ts";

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
const thinking = (text: string, over: { streaming?: boolean; startedAt?: number; duration?: number } = {}): ProcessStep => ({
  kind: "thinking",
  key: `th-${text}`,
  text,
  ...over,
});
/** Segments keyed as `turnAssembly.ts` keys them: a string is something said. */
const turn = (...parts: readonly (string | ProcessStep[])[]): TurnSegment[] =>
  parts.map((part, at) => (typeof part === "string" ? { kind: "text", key: `txt-${at}`, text: part } : { kind: "process", key: `proc-${at}`, steps: part }));
const outline = (groups: readonly WorkGroup[]) => groups.map(({ words, steps }) => [words?.text, ...steps.map((step) => step.key)]);

describe("a turn as what was said and what was done for it", () => {
  it("puts the steps under the words before them; the first have none", () => {
    const groups = workGroups(turn([tool("a")], "Looking.", [tool("b"), tool("c")], "Done."));
    assert.deepEqual(outline(groups), [[undefined, "a"], ["Looking.", "b", "c"], ["Done."]]);
  });

  it("hands a thought to the step it led to, also across what was said in between", () => {
    const groups = workGroups(turn([thinking("Look first", { duration: 2000 })], "Looking.", [thinking("In here", { duration: 1000 }), tool("a")]));
    assert.deepEqual(outline(groups), [["Looking.", "a"]], "nothing is left of what was only the thought");
    const step = groups[0]!.steps[0] as ToolStep;
    assert.deepEqual(step.thought, { text: "Look first\n\nIn here", duration: 3000 });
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

  it("keeps the answer last when the memory was organized after it", () => {
    const organized: ProcessStep = { kind: "organized", key: "o", summary: "" };
    const groups = answeredGroups(workGroups(turn([tool("a")], "All green.", [organized])), "txt-1");
    assert.deepEqual(outline(groups), [[undefined, "a"], [undefined, "o"], ["All green."]]);
  });
});

describe("what of a turn at work stands in the open", () => {
  const standing = (segments: TurnSegment[], writes: boolean) =>
    standingAtWork(workGroups(segments), foldedWhileLive(segments, writes)).map(({ words, line }) => `${words ? "words" : ""}${line ? "+line" : ""}`);

  it("has the latest thing said and the step it is on", () => {
    assert.deepEqual(standing(turn([tool("a")]), false), ["+line"]);
    assert.deepEqual(standing(turn([tool("a")], "Looking.", [tool("b")]), false), ["", "words+line"]);
  });

  it("keeps the words before while new ones are written, without the step under them", () => {
    assert.deepEqual(standing(turn("Looking.", [tool("a")], "Now"), true), ["words", "words+line"]);
    assert.deepEqual(standing(turn("Looking.", [tool("a")], "Now the tests.", [tool("b")]), false), ["", "words+line"]);
  });

  it("leaves what a reader looks at, its step too, until it may go", () => {
    const groups = workGroups(turn("Looking.", [tool("a")], "Now the tests.", [tool("b")]));
    assert.deepEqual(
      standingAtWork(groups, new Set()).map(({ words, line }) => [words, line]),
      [
        [true, true],
        [true, true],
      ],
    );
  });
});

describe("the lines of what was done for one thing said", () => {
  it("makes one of finished steps in a row; what runs or was opened has its own, in its place", () => {
    const steps = [tool("a"), tool("b"), tool("c"), tool("d"), tool("e", { status: "running" })];
    const shape = (own?: (step: ProcessStep) => boolean) =>
      workItems(steps, own).map((item) => (item.kind === "run" ? item.steps.map((step) => step.key) : item.step.key));
    assert.deepEqual(shape(), [["a", "b", "c", "d"], "e"]);
    assert.deepEqual(
      shape((step) => step.key === "b"),
      [["a"], "b", ["c", "d"], "e"],
    );
  });

  it("opens on a line for each, and on one for the same kind in a row; one that failed has its own", () => {
    const read = (key: string, over: Partial<ToolStep> = {}) => tool(key, { label: { verb: "read", group: "read", activity: "read" }, ...over });
    const rows = runRows([read("a"), read("b"), read("c", { status: "error" }), tool("d")]).map((row) => row.map((step) => step.key));
    assert.deepEqual(rows, [["a", "b"], ["c"], ["d"]]);
  });
});

describe("the step a turn is on", () => {
  const groupOf = (...steps: ProcessStep[]) => workGroups(turn(steps))[0];

  it("is the one that runs, and says how many more do", () => {
    const at = nowAt(groupOf(tool("a", { status: "running" }), tool("b", { status: "running" }), tool("c")), T0);
    assert.deepEqual([at.step?.key, at.others.map((step) => step.key)], ["b", ["a"]]);
  });

  it("stays the last one for a moment, then is that it thinks", () => {
    const group = groupOf(tool("a", { startedAt: T0, duration: 500 }), thinking("Which first", { streaming: true, startedAt: T0 + 500 }));
    assert.equal(nowAt(group, T0 + 1500).step?.key, "a");
    assert.equal(nowAt(group, T0 + 1500).thinks, undefined);
    assert.deepEqual(nowAt(group, T0 + 3000), { others: [], thinks: { since: T0 + 500, text: "Which first" } });
  });

  it("is that it thinks from the start when nothing was done yet", () => {
    assert.ok(nowAt(groupOf(thinking("Which first", { streaming: true, startedAt: T0 })), T0 + 100).thinks);
  });

  it("is the last one where the turn broke off, also in the middle of a thought", () => {
    assert.equal(nowAt(groupOf(tool("a"), thinking("And then"))).step?.key, "a");
  });

  it("is not what woke the turn: the head says that", () => {
    const trigger: ProcessStep = { kind: "trigger", key: "t", trigger: { line: { label: "named", name: "Nightly" }, body: "" } };
    assert.equal(nowAt(groupOf(trigger), T0).step, undefined);
  });
});

describe("a thought opened while it was thought", () => {
  it("is found again as the step it led to", () => {
    const text = `Which first. ${"Then the other. ".repeat(20)}`;
    const live = workGroups(turn([tool("a"), thinking(text, { streaming: true })]));
    const stored = workGroups(turn([tool("a"), thinking(text), tool("b")]));
    const id = thoughtLine(live, text.slice(0, 200));
    assert.ok(id);
    assert.equal(thoughtLine(stored, text.slice(0, 200)), id);
    assert.ok(lineIds(stored[0]!.steps.at(-1)!).includes(id));
  });

  it("one that was thrown away opens no other step's", () => {
    const groups = workGroups(turn([thinking("An older thought."), tool("a"), tool("b")]));
    assert.equal(thoughtLine(groups, "What came to nothing."), undefined);
    assert.equal(thoughtLine(groups, ""), undefined);
  });
});
