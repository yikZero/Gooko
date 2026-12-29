// What a person typed, for their message bubble: shown as they wrote it, line breaks, indents, numbers and marks
// included. Only code in backticks, a closed fenced block, a web address and a `[words](address)` link are told apart;
// `@Name` is found in the text that is left (mentions.ts). The box they typed in shows no more than that either. iOS has
// the same rules (ChatTypedText.swift); both run test/fixtures/typed-text.json.
import { nextFence } from "../../../src/shared/markdown-fences.ts";

export type TypedPart =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "code"; readonly text: string }
  /** A fenced block, without its fence lines and the empty lines around it. */
  | { readonly kind: "block"; readonly text: string }
  | { readonly kind: "link"; readonly text: string; readonly href: string };

// In turn: code on one line in as many backticks on either side, a link with words, a bare address (it ends at a
// full-width mark, as `https://a.com，然后` does not go on).
const INLINE =
  /(?<![`\\])(`+)(?!`)([^\n]*?[^`\n])\1(?!`)|(?<![!\\])\[([^[\]\n]+)\]\((https?:\/\/[^\s()<>]+(?:\([^\s()<>]*\)[^\s()<>]*)*)\)|https?:\/\/[^\s<>"`。．，、？！：；（）【】「」『』〈〉《》]+/gi;
const FENCE = /^\s*(?:`{3}|~{3})/;

export function typedParts(source: string): TypedPart[] {
  const parts: TypedPart[] = [];
  const lines = source.split("\n");
  let prose: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const end = FENCE.test(lines[i]!) ? closingFence(lines, i) : undefined;
    const code = lines.slice(i + 1, end ?? i).join("\n");
    // Nothing in it: both its fence lines stay.
    if (end === undefined || !code.trim()) {
      prose.push(...lines.slice(i, (end ?? i) + 1));
      i = end ?? i;
      continue;
    }
    while (prose.length > 0 && !prose.at(-1)!.trim()) prose.pop();
    if (prose.length > 0) inline(prose.join("\n"), parts);
    prose = [];
    parts.push({ kind: "block", text: code });
    i = end;
    while (i + 1 < lines.length && !lines[i + 1]!.trim()) i += 1;
  }
  if (prose.length > 0) inline(prose.join("\n"), parts);
  return parts;
}

/** The line that closes the fence on line `start`; none: it is still text. */
function closingFence(lines: readonly string[], start: number): number | undefined {
  const open = nextFence(undefined, lines[start]!);
  if (!open) return undefined;
  for (let i = start + 1; i < lines.length; i += 1) if (!nextFence(open, lines[i]!)) return i;
  return undefined;
}

function inline(text: string, parts: TypedPart[]): void {
  let last = 0;
  const add = (part: TypedPart, start: number, end: number) => {
    if (start > last) parts.push({ kind: "text", text: text.slice(last, start) });
    parts.push(part);
    last = end;
  };
  for (const match of text.matchAll(INLINE)) {
    const [whole, , code, words, href] = match;
    const end = match.index + whole.length;
    if (code !== undefined) add({ kind: "code", text: unpadded(code) }, match.index, end);
    else if (words !== undefined && href !== undefined) {
      if (URL.canParse(href)) add({ kind: "link", text: words, href }, match.index, end);
    } else {
      const url = withoutProse(whole);
      if (URL.canParse(url)) add({ kind: "link", text: url, href: url }, match.index, match.index + url.length);
    }
  }
  if (last < text.length) parts.push({ kind: "text", text: text.slice(last) });
}

/** One space at either end only sets the code off from its backticks (`` ` ``). */
function unpadded(code: string): string {
  return /^ .* $/.test(code) && code.trim() ? code.slice(1, -1) : code;
}

/** An address without the sentence's own marks after it; a bracket stays when it was opened in the address. */
function withoutProse(url: string): string {
  let end = url.length;
  for (; end > 0; end -= 1) {
    const last = url[end - 1]!;
    if (".,;:!?'\"]".includes(last)) continue;
    const kept = url.slice(0, end);
    if (last === ")" && kept.split(")").length > kept.split("(").length) continue;
    break;
  }
  return url.slice(0, end);
}
