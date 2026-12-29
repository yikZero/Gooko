// The parts of a message bubble's text (apps/desktop/src/typedText.ts). iOS runs the same cases
// (apps/ios/GookoTests/ChatTypedTextTests.swift).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { typedParts } from "../apps/desktop/src/typedText.ts";

const CASES: readonly { why: string; text: string; parts: string[][] }[] = JSON.parse(
  readFileSync(new URL("fixtures/typed-text.json", import.meta.url), "utf8"),
);

test("a bubble shows what was typed, with only code and links told apart, over the cases both apps run", () => {
  for (const { why, text, parts } of CASES) {
    const read = typedParts(text).map((part) => (part.kind === "link" ? [part.kind, part.text, part.href] : [part.kind, part.text]));
    assert.deepEqual(read, parts, why);
  }
});
