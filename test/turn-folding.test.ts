import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  foldedWhileLive,
  foldThoughts,
  foldTurnSegments,
  formatSeconds,
  formatStepDuration,
  formatTurnDuration,
  mightNeedUserMessageCollapse,
  previewText,
  type RawTurnSegment,
  resolveTurnStop,
  shouldCollapseUserMessageHeight,
  USER_MESSAGE_COLLAPSE_THRESHOLD,
  USER_MESSAGE_COLLAPSED_HEIGHT,
} from "../apps/desktop/src/turnFolding.ts";

describe("turn folding and duration helpers", () => {
  it("while a turn runs, folds all but the latest thing said and the steps since", () => {
    const turn = [
      { kind: "process", key: "p0" },
      { kind: "text", key: "x1" },
      { kind: "process", key: "p2" },
      { kind: "text", key: "x3" },
      { kind: "process", key: "p4" },
      { kind: "text", key: "x5" },
    ] as const;
    const under = (count: number, writes = true) => [...foldedWhileLive(turn.slice(0, count), writes)];
    assert.deepEqual(under(0), []);
    assert.deepEqual(under(1), [], "nothing said yet: the steps stand under the head");
    assert.deepEqual(under(2), ["p0"]);
    assert.deepEqual(under(3), ["p0"]);
    // The next thing said is still being written: the one before it stays until it is whole.
    assert.deepEqual(under(4), ["p0", "p2"]);
    // With no step after it, as before a question to its person.
    assert.deepEqual(under(4, false), ["p0", "x1", "p2"]);
    assert.deepEqual(under(5), ["p0", "x1", "p2"]);
    assert.deepEqual(under(6), ["p0", "x1", "p2", "p4"]);
    assert.deepEqual([...foldedWhileLive([{ kind: "text", key: "x0" }], true)], []);
  });

  it("folds nothing when a turn has no steps", () => {
    const pureText: RawTurnSegment<string, undefined>[] = [{ kind: "text", key: "x0", text: "Hello!" }];
    assert.equal(foldTurnSegments(pureText).folded, false);
  });

  it("folds all but the final answer of a turn that said and did several things", () => {
    const segs: RawTurnSegment<string, undefined>[] = [
      { kind: "process", key: "p0", steps: ["th0", "tool0"] },
      { kind: "text", key: "x0", text: "Now updating the PR description:" },
      { kind: "process", key: "p1", steps: ["tool1"] },
      { kind: "text", key: "x1", text: "All checks pass and the PR is ready." },
    ];
    const res = foldTurnSegments(segs);
    assert.equal(res.folded, true);
    assert.equal(res.finalText?.text, "All checks pass and the PR is ready.");
    assert.equal(res.answered, true);
  });

  it("folds aborted multi-round turns that end on a process segment cleanly without trailing prose", () => {
    const segs: RawTurnSegment<string, undefined>[] = [
      { kind: "process", key: "p0", steps: ["tool0"] },
      { kind: "text", key: "x0", text: "Waiting for CI..." },
      { kind: "process", key: "p1", steps: ["tool1-fail"] },
    ];
    const res = foldTurnSegments(segs, true);
    assert.equal(res.folded, true);
    assert.equal(res.finalText, undefined);
  });

  it("keeps the last words out when a turn gave way to a message or ended on a card, so it is not a bare bar", () => {
    const segs: RawTurnSegment<string, undefined>[] = [
      { kind: "process", key: "p0", steps: ["read"] },
      { kind: "text", key: "x0", text: "The report is here." },
      { kind: "process", key: "p1", steps: ["bash"] },
      { kind: "text", key: "x1", text: "Setting up the browser." },
      { kind: "process", key: "p2", steps: ["start_job"] },
    ];
    const res = foldTurnSegments(segs);
    assert.equal(res.finalText?.text, "Setting up the browser.");
    assert.equal(res.answered, false);
  });

  it("keeps the answer the answer when the conversation was organized into memory after it, and heads no turn for that alone", () => {
    const isAside = (step: string) => step === "organized";
    const segs: RawTurnSegment<string, undefined>[] = [
      { kind: "process", key: "p0", steps: ["bash"] },
      { kind: "text", key: "x1", text: "All green." },
      { kind: "process", key: "p2", steps: ["organized"] },
    ];
    const res = foldTurnSegments(segs, false, isAside);
    assert.deepEqual([res.finalText?.text, res.answered], ["All green.", true]);
    // Stopped or not: the answer was there before.
    assert.equal(foldTurnSegments(segs, true, isAside).finalText?.text, "All green.");
    assert.equal(foldTurnSegments(segs.slice(1), false, isAside).folded, false);
  });

  it("ignores trailing whitespace-only text segments when determining finalText", () => {
    const segs: RawTurnSegment<string, undefined>[] = [
      { kind: "process", key: "p0", steps: ["tool0"] },
      { kind: "text", key: "x0", text: "Real answer" },
      { kind: "text", key: "x1", text: "   \n  " },
    ];
    const res = foldTurnSegments(segs);
    assert.equal(res.folded, true);
    assert.equal(res.finalText?.text, "Real answer");
  });

  it("words a turn's duration cleanly across Chinese and English", () => {
    assert.equal(formatTurnDuration(348_000, "zh-CN"), "5 分 48 秒");
    assert.equal(formatTurnDuration(348_000, "en"), "5m 48s");
    // Any other language in its own words (Intl.DurationFormat), not English's.
    assert.equal(formatTurnDuration(348_000, "ja"), "5m48s");

    assert.equal(formatTurnDuration(42_000, "zh-CN"), "42 秒");
    assert.equal(formatTurnDuration(42_000, "en"), "42s");
    assert.equal(formatTurnDuration(3_720_000, "zh-CN"), "1 小时 2 分");
    assert.equal(formatTurnDuration(3_720_000, "en"), "1h 2m");
  });

  it("writes whole seconds in the language's words: units that are 0 left out, 0 seconds alone kept", () => {
    assert.equal(formatSeconds(0, "en"), "0s");
    assert.equal(formatSeconds(0, "zh-CN"), "0 秒");
    assert.equal(formatSeconds(300, "en"), "5m");
    assert.equal(formatSeconds(3600, "zh-CN"), "1 小时");
    // Hours drop the seconds.
    assert.equal(formatSeconds(7322, "en"), "2h 2m");
    assert.equal(formatTurnDuration(200, "en"), "1s");
  });

  it("says how long a step took from a full second on, and does not round one up to it", () => {
    assert.equal(formatStepDuration(0, "en"), undefined);
    assert.equal(formatStepDuration(999, "en"), undefined);
    assert.equal(formatStepDuration(1000, "en"), "1.0s");
    assert.equal(formatStepDuration(72_000, "zh-CN"), "1 分 12 秒");
  });

  it("pre-filters short user messages and applies hysteresis to long rendered heights", () => {
    assert.equal(mightNeedUserMessageCollapse("好的，帮我看下"), false);
    assert.equal(mightNeedUserMessageCollapse("a\nb\nc\nd\ne\nf\ng"), false);
    assert.equal(mightNeedUserMessageCollapse("1\n2\n3\n4\n5\n6\n7\n8\n9"), true);
    assert.equal(mightNeedUserMessageCollapse("x".repeat(140)), true);

    assert.equal(shouldCollapseUserMessageHeight(USER_MESSAGE_COLLAPSED_HEIGHT), false);
    assert.equal(shouldCollapseUserMessageHeight(USER_MESSAGE_COLLAPSE_THRESHOLD), false);
    assert.equal(shouldCollapseUserMessageHeight(USER_MESSAGE_COLLAPSE_THRESHOLD + 1), true);
    assert.equal(shouldCollapseUserMessageHeight(Number.NaN), false);
  });

  it("hands thoughts to the step they led to, joins back-to-back ones, and leaves ones before words, the end or still live", () => {
    type Step =
      { kind: "thinking"; key: string; text: string; duration?: number; streaming?: boolean } | { kind: "tool"; key: string } | { kind: "words"; key: string };
    const steps: Step[] = [
      { kind: "thinking", key: "a", text: "look first", duration: 2_000 },
      { kind: "thinking", key: "b", text: "then grep", duration: 3_000 },
      { kind: "tool", key: "t1" },
      { kind: "thinking", key: "c", text: "hard part", duration: 60_000 },
      { kind: "tool", key: "t2" },
      { kind: "thinking", key: "d", text: "summing up", duration: 1_000 },
      { kind: "words", key: "n" },
      { kind: "thinking", key: "e", text: "now", streaming: true },
      { kind: "tool", key: "t3" },
    ];
    const out = foldThoughts(steps);
    assert.deepEqual(
      out.map((s) => [s.kind, s.key, "thought" in s ? s.thought : undefined]),
      [
        ["tool", "t1", { text: "look first\n\nthen grep", duration: 5_000 }],
        ["tool", "t2", { text: "hard part", duration: 60_000 }],
        ["thinking", "d", undefined],
        ["words", "n", undefined],
        ["thinking", "e", undefined],
        ["tool", "t3", undefined],
      ],
    );
  });

  it("previews a long tool text by its first or last lines and a character cap", () => {
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n");
    assert.deepEqual(previewText(`${lines}\n\n`, 4, 1000, "head"), { text: "line 1\nline 2\nline 3\nline 4", hiddenLines: 26, cut: true });
    assert.deepEqual(previewText(lines, 3, 1000, "tail"), { text: "line 28\nline 29\nline 30", hiddenLines: 27, cut: true });
    // Short enough: the whole text, trailing blank lines dropped.
    assert.deepEqual(previewText("ok\n", 4, 1000, "tail"), { text: "ok", hiddenLines: 0, cut: false });
    // One line over is shown whole rather than hidden behind a control as tall as itself.
    assert.deepEqual(previewText("a\nb\nc\nd\ne", 4, 1000, "head"), { text: "a\nb\nc\nd\ne", hiddenLines: 0, cut: false });
    // One long line is cut by characters, from the side that is kept.
    const long = `${"x".repeat(50)}END`;
    assert.deepEqual(previewText(long, 4, 10, "tail"), { text: "…xxxxxxxEND", hiddenLines: 0, cut: true });
    assert.deepEqual(previewText(long, 4, 10, "head"), { text: "xxxxxxxxxx…", hiddenLines: 0, cut: true });
    // Lines the character cap drops count as hidden too; an emoji is never cut in half.
    const wide = Array.from({ length: 12 }, (_, i) => `${i}${"y".repeat(9)}`).join("\n");
    assert.equal(previewText(wide, 10, 25, "tail").hiddenLines, 9);
    assert.equal(previewText("ab😀cd", 4, 3, "head").text, "ab…");
    assert.equal(previewText("ab😀cd", 4, 3, "tail").text, "…cd");
  });

  it("tells how a turn ended: stopped, failed, or cut off with tools that never answered", () => {
    assert.deepEqual(resolveTurnStop({ kind: "aborted" }, undefined, false), { kind: "aborted" });
    assert.deepEqual(resolveTurnStop({ kind: "length" }, undefined, false), { kind: "length" });
    assert.deepEqual(resolveTurnStop({ kind: "error", message: "rate limited", raw: "429 rate limited" }, undefined, false), {
      kind: "error",
      message: "rate limited",
      raw: "429 rate limited",
    });
    assert.deepEqual(resolveTurnStop(undefined, true, true), { kind: "cut" });
    assert.equal(resolveTurnStop(undefined, true, false), undefined);
    assert.equal(resolveTurnStop(undefined, undefined, true), undefined);
  });
});
