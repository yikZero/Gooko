// The one-line preview of a Markdown text, for every place that shows a message as a line: a conversation's newest one
// (`ConversationInfo.preview`), a run's reply on its card (`RunResultCard.preview`), a task's question, a notification
// (src/push/notice.ts). The server sends the line; the apps only cut it to the room they have.

import { humanizeGookoUris } from "./gooko-uri.ts";
import { cut, safeSlice } from "./message-format.ts";

/** The row under a table's head (`|---|:--:|`), a line of its own; with a `|`, or it is a rule across the page. */
const TABLE_RULE = /^(?=.*\|)[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t\r]*$/m;
/** The same where a stored preview already joined the lines. */
const JOINED_RULE = /\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)+\|?/;

/** A table's cells as they stand, for a text that is nothing else. */
const withoutRules = (text: string): string =>
  text
    .replace(new RegExp(TABLE_RULE, "gm"), "")
    .replace(new RegExp(JOINED_RULE, "g"), "\n")
    .replace(/^[ \t]*\||\|[ \t\r]*$/gm, "")
    .replace(/\|[ \t]+\|/g, " ");

/** `text` without its tables, which say little on one line: from the row over the rule to the last row with a `|`. Where the lines were joined nothing tells its rows from the words around them: those stay. */
export function withoutTables(text: string): string {
  if (!TABLE_RULE.test(text) && !JOINED_RULE.test(text)) return text;
  const kept: string[] = [];
  let inTable = false;
  for (const line of text.split("\n")) {
    if (TABLE_RULE.test(line)) {
      if (!inTable && kept.at(-1)?.includes("|")) kept.pop();
      inTable = true;
      continue;
    }
    inTable &&= line.includes("|");
    if (!inTable) kept.push(JOINED_RULE.test(line) ? withoutRules(line) : line);
  }
  return kept.join("\n");
}

/** Where a link or picture goes: an address, or one in `<…>` for a path with spaces, and a title in quotes after it. */
const TARGET = String.raw`(?:<[^<>\n]*>|(?:[^()\s]|\([^()\s]*\))*)(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'))?`;
const IMAGE = new RegExp(String.raw`!\[([^[\]\n]*)\]\(${TARGET}\)`, "g");
const LINK = new RegExp(String.raw`\[([^[\]\n]*)\]\(${TARGET}\)`, "g");

/** A path or an address written with spaces and without `<…>`, as people and models do. */
const SPACED_LINK = /\[([^[\]\n]*)\]\((?=[~/.]|[a-z]+:)(?:[^()\n]|\([^()\n]*\))*\)/gi;

/** A picture where only words show is its description; one without a description is `unnamed`, or nothing. */
export const imagesAsWords = (markdown: string, unnamed = ""): string =>
  markdown.replace(IMAGE, (_, description: string) => (description.trim() ? description : unnamed));

export const withoutImages = (markdown: string): string => markdown.replace(IMAGE, "");

/** `markdown` without its fenced code, also code still open at the end. */
export const withoutCode = (markdown: string): string => markdown.replace(/(`{3,}|~{3,})[\s\S]*?(?:\1|$)/g, " ");

/** Emphasis in single marks (and `***`), not a glob, a product or a name with underscores. An escaped mark is a character. */
const withoutEmphasis = (markdown: string): string =>
  markdown
    .replace(/(?<![\w*`/.\\-])(\*{3}|\*)(?=[^\s*])([^*\n`]+?)(?<=[^\s\\])\1(?![\w*`/.])/g, "$2")
    .replace(/(?<![\w`/.\\-])_(?=[^\s_])([^_\n`]+?)(?<=[^\s\\])_(?![\w`/.])/g, "$1");

const strip = (text: string, tables = withoutTables): string =>
  imagesAsWords(tables(withoutCode(text)).replace(/<br\s*\/?>/gi, " "))
    .replace(LINK, "$1")
    .replace(SPACED_LINK, "$1")
    .replace(/!\[([^[\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*(?:\([^()\n]*)?$/g, "$1")
    .replace(/\[([^[\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*(?:\([^()\n]*)?$/g, "$1")
    .replace(/(?:^|\n)[ \t]*(?:#{1,6}\s+|>\s*|[-*+]\s+)/g, " ")
    .replace(/(^|\s)#{1,6}\s+/g, "$1")
    .replace(/(\*\*|~~)([^\n]*?)\1/g, "$2")
    .replace(/(^|[^\w`])__([^\n`]+?)__(?=[^\w`]|$)/g, "$1$2")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

/**
 * A Markdown text on one line, without its syntax. Its tables and its code are left out, unless there is nothing
 * else to show.
 */
export const plainPreview = (text: string): string => {
  // Bounded before the regex passes, so a pathological message never stalls a transaction.
  const start = humanizeGookoUris(withoutEmphasis(safeSlice(text, 0, 4096)));
  const unfenced = start.replace(/^[ \t]*(?:`{3,}|~{3,}).*$/gm, "");
  return strip(start) || strip(start, withoutRules) || strip(unfenced) || strip(unfenced, withoutRules);
};

/** The first sentence of a text on one line, for the line the whole of it opens under. */
export const firstSentence = (text: string): string => {
  const line = plainPreview(text.split(/[。；\n]/).find((part) => part.trim()) ?? "") || plainPreview(text);
  return cut(line, 64);
};
