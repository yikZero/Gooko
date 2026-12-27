// A Markdown text as its words (src/shared/markdown-text.ts), for the server's search index and the desktop's offline
// one. iOS runs the same cases (apps/ios/GookoTests/MarkdownPlainTextTests.swift).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { markdownText } from "../src/shared/markdown-text.ts";

const CASES: readonly { readonly why: string; readonly markdown: string; readonly text: string }[] = JSON.parse(
  readFileSync(new URL("fixtures/markdown-text.json", import.meta.url), "utf8"),
);

test("the words of a Markdown text, over the cases both apps run", () => {
  for (const { why, markdown, text } of CASES) assert.equal(markdownText(markdown), text, why);
});
