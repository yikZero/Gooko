import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  formatSeconds,
  formatStepDuration,
  formatTurnDuration,
  mightNeedUserMessageCollapse,
  previewText,
  shouldCollapseUserMessageHeight,
  USER_MESSAGE_COLLAPSE_THRESHOLD,
  USER_MESSAGE_COLLAPSED_HEIGHT,
} from "../apps/desktop/src/turnFolding.ts";

describe("turn folding and duration helpers", () => {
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
});
