// A Markdown text as the words a reader sees, line for line: what search looks through, the server's index and the copy
// each app keeps for when it is offline. Only prose loses its marks. What is not Markdown stays as written: fenced code,
// code spans, escaped characters and addresses, so `__init__` in code or a path with `__tests__` is found as it stands.
// Pure: the server and the desktop share it. iOS has the same rule (apps/ios/Gooko/Store/MarkdownPlainText.swift), which
// also makes the words of a quoted reply; both run test/fixtures/markdown-text.json.
//
// The one-line preview of a message is another question (plain-preview.ts): it leaves code out and takes a text cut short.

import { nextFence } from "./markdown-fences.ts";

/** Taken out of a line while its marks are stripped: `HELD`, its number, `HELD`. A private-use character no text has. */
const HELD = "\u{f0000}";
const HELD_RE = /\u{f0000}(\d+)\u{f0000}/gu;

/** An escaped character, or a code span: a run of backticks up to the next run of as many. */
const ESCAPE_OR_CODE = /\\([\\`*_{}[\]()#+\-.!|>~])|(?<!`)(`+)(?!`)(.*?[^`])\2(?!`)/g;
const TAGS = /<\/?(?:details|summary|sup|sub|kbd|mark|span|div|p|strong|em|b|i|code|pre|del|ins)\b[^<>]*>/gi;
/** Where a link or picture goes: an address, or one in `<…>` for a path with spaces, and a title in quotes after it. Its groups: `angled`, `bare`. */
export const LINK_TARGET = String.raw`(?:<(?<angled>[^<>\n]*)>|(?<bare>(?:[^()\s]|\([^()\s]*\))*))(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'))?`;
const IMAGE = new RegExp(String.raw`!\[([^[\]]*)\]\(${LINK_TARGET}\)`, "g");
const LINK = new RegExp(String.raw`\[([^[\]]*)\]\(${LINK_TARGET}\)`, "g");
/** In `<…>`, or bare up to a mark that closes emphasis around it. */
const ADDRESS = /<(https?:\/\/[^\s<>]+)>|https?:\/\/[^\s<>*~|]*[^\s<>*~|_]/gi;
/** A line across, or the row under a table's head. */
const RULE = /^(?:\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)+\|?|(?:[-*_][ \t]*){3,})$/;
const BLOCK_MARK = /^(?:>[ \t]*)*(?:#{1,6}[ \t]+|[-*+][ \t]+(?:\[[ xX]\][ \t]+)?|>[ \t]*)/;
const TABLE_ROW = /^\|(.+)\|$/;
// How far a mark looks for the one that closes it: a long line of code nobody fenced has many that nothing closes.
const STRONG = /(\*\*\*|\*\*|~~)(?=\S)(.{0,1000}?\S)\1/g;
// `*` and `_` inside a word are part of it (`2*3*4`, `snake_case_name`).
const STAR = /(^|[^\w*])\*(?=[^\s*])([^*]*[^\s*])\*(?=[^\w*]|$)/g;
// `__init__` typed without backticks is a name: the bubble shows it as typed, and a model writes bold with `**`.
const UNDERSCORE = /(^|\W)(?!__[A-Za-z]\w*__(?:\W|$))(_{1,3})(?=[^\s_])(.{0,1000}?[^\s_])\2(?=\W|$)/g;

const cells = (row: string): string =>
  row
    .split("|")
    .map((cell) => cell.trim())
    .join(" · ");

function proseLine(line: string): string {
  const held: string[] = [];
  const restore = (text: string) => text.replace(HELD_RE, (_, index: string) => held[Number(index)] ?? "");
  const hold = (text: string) => `${HELD}${held.push(restore(text)) - 1}${HELD}`;
  return restore(
    line
      .replace(ESCAPE_OR_CODE, (_, escaped: string | undefined, _ticks, code: string) => hold(escaped ?? code.trim()))
      .replace(/<br\s*\/?>/gi, " ")
      .replace(TAGS, " ")
      .replace(IMAGE, "$1")
      .replace(LINK, (_, label: string, angled: string | undefined, bare: string | undefined) => (label.trim() ? label : (angled ?? bare ?? "")))
      .replace(ADDRESS, (bare, bracketed: string | undefined) => hold(bracketed ?? bare))
      .replace(BLOCK_MARK, "")
      .replace(TABLE_ROW, (_, row: string) => cells(row))
      .replace(STRONG, "$2")
      .replace(STAR, "$1$2")
      .replace(UNDERSCORE, "$1$3"),
  ).trim();
}

/** `markdown` without its marks; the line breaks stay, and fenced code without its fences. */
export function markdownText(markdown: string): string {
  const out: string[] = [];
  let open: string | undefined;
  for (const line of markdown.split(/\r?\n/)) {
    const inside = open;
    open = nextFence(open, line);
    if (Boolean(inside) !== Boolean(open)) continue;
    if (inside) out.push(line);
    else if (!RULE.test(line.trim())) out.push(proseLine(line.trim()));
  }
  return out.join("\n").trim();
}
