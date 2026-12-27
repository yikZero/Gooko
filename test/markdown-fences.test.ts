// Fenced code blocks as CommonMark reads them (src/shared/markdown-fences.ts), shared by the server and the desktop. iOS
// runs the same cases (apps/ios/GookoTests/MarkdownFencesTests.swift).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fenceReader, withoutFencedBlocks } from "../src/shared/markdown-fences.ts";

interface Case {
  readonly why: string;
  readonly lines: readonly string[];
  readonly code: readonly boolean[];
}
const CASES: readonly Case[] = JSON.parse(readFileSync(new URL("fixtures/markdown-fences.json", import.meta.url), "utf8"));

test("which lines are fenced code, over the cases both apps run", () => {
  for (const { why, lines, code } of CASES) {
    const inFence = fenceReader();
    assert.deepEqual(
      lines.map((line) => inFence(line)),
      code,
      why,
    );
  }
});

test("a text without its fenced blocks keeps its line count", () => {
  assert.equal(withoutFencedBlocks("a\n```\ncode\n```\nb\n```\nstreaming"), "a\n\n\n\nb\n\n");
});
