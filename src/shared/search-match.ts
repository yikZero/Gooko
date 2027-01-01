// What a search finds in a text and what it marks there: one rule for the server's index (src/search.ts), the desktop
// app's search without a connection (apps/desktop/electron/history-cache.ts) and the words it highlights in a
// conversation. The iOS app has the same rule in Swift (Store/SearchMatch.swift); test/fixtures/search-match.json has
// the cases all of them are held to.
import { safeSlice } from "./message-format.ts";

const CJK = String.raw`\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}`;
const CJK_RUN = new RegExp(`[${CJK}]+`, "gu");
/** What the index takes as part of a word (FTS5 `unicode61` with `tokenchars '-_#'`), CJK aside: those runs are words of their own. */
const WORD = String.raw`[[\p{L}\p{N}\p{Co}\-_#]--[${CJK}]]`;
/** Latin letters, which the index reads without their accents, and accents that are characters of their own. By range: a script's property takes ten times as long. */
const ACCENTED = /[\u00c0-\u024f\u1e00-\u1eff\u212a\u212b]|[\u0300-\u0331]/g;

/**
 * Full-width letters and digits (`ＡＰＩ ２０２７`) as ASCII, one UTF-16 unit for one so offsets stay put: FTS5
 * `unicode61` does not fold them. Full-width punctuation stays (a search for `，` itself still finds it).
 */
export function foldWidth(text: string): string {
  return text.replace(/[０-９Ａ-Ｚａ-ｚ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
}

export function stripDiacritics(raw: string): string {
  return raw.normalize("NFD").replace(/\p{Diacritic}/gu, "");
}

/** What `indexed` changes beside the case. */
const OTHER_FORMS = new RegExp(`[０-９Ａ-Ｚａ-ｚ]|${ACCENTED.source}`);

/** As the index reads a text: case, width and the accents of Latin letters make no difference. */
const indexed = (text: string) => foldWidth(text.toLowerCase()).replace(ACCENTED, (c) => c.normalize("NFD").replace(/\p{Mn}/gu, ""));

/**
 * CJK runs in two-character pieces with spaces around them, and the last character by itself, so the index has words
 * to find in them: `修复OAuth登录` -> `修复 复 OAuth 登录 录`.
 */
export function inCjkPieces(text: string): string {
  return foldWidth(text).replace(CJK_RUN, (run) => {
    const pieces: string[] = [];
    for (let i = 0; i < run.length; i += 1) pieces.push(run.slice(i, i + 2));
    return ` ${pieces.join(" ")} `;
  });
}

/** A word the index has to have: `prefix` takes the words that begin with it too. */
export interface SearchClause {
  readonly text: string;
  readonly prefix: boolean;
}

export interface SearchQuery {
  /** All of them, each at the start of a word. None for a query without a letter or digit (`🎉`, `，`). */
  readonly clauses: readonly SearchClause[];
  /** All of them, in lower case, anywhere in the text. They are also what is marked in it. */
  readonly terms: readonly string[];
}

const MAX_CLAUSES = 20;

/** The letters and digits of a piece between CJK runs, without the punctuation around them (`：50` -> `50`). */
const trimPiece = (piece: string) => piece.replace(/^[^\p{L}\p{N}#]+|[^\p{L}\p{N}]+$/gu, "");

export function parseSearchQuery(raw: string): SearchQuery {
  const clauses = new Map<string, SearchClause>();
  const terms: string[] = [];
  const addClause = (text: string, prefix: boolean) => {
    if (clauses.size < MAX_CLAUSES) clauses.set(`${text}${prefix ? "*" : ""}`, { text, prefix });
  };
  const addWords = (segment: string) => {
    for (const word of segment.split(/[^\p{L}\p{N}\-_#]+/u).filter(Boolean)) addClause(word, word.length >= 2);
  };

  for (const part of foldWidth(safeSlice(raw.trim(), 0, 200))
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 8)) {
    // A word with CJK in it is checked piece by piece, the punctuation between them dropped (`修复OAuth登录` ->
    // 修复, oauth, 登录; `证书，续费` -> 证书, 续费), as the clauses are. Any other word as typed (`c++`, `🎉`, `，`).
    const pieces: string[] = [];
    let cursor = 0;
    for (const { 0: run, index } of part.matchAll(CJK_RUN)) {
      addWords(part.slice(cursor, index));
      pieces.push(trimPiece(part.slice(cursor, index)), run);
      // One character begins a piece of two, or is the last one by itself.
      if (run.length === 1) addClause(run, true);
      for (let i = 0; i < run.length - 1; i += 1) addClause(run.slice(i, i + 2), false);
      cursor = index + run.length;
    }
    addWords(part.slice(cursor));
    if (cursor > 0) pieces.push(trimPiece(part.slice(cursor)));
    terms.push(...(cursor > 0 ? pieces.filter(Boolean) : [part]).map((term) => term.toLowerCase()));
  }
  return { clauses: [...clauses.values()], terms };
}

export function matchesAllTerms(haystackLower: string, terms: readonly string[]): boolean {
  const hay = foldWidth(haystackLower);
  let folded: string | undefined;
  for (const term of terms) {
    if (hay.includes(term)) continue;
    // Match SQLite FTS5 `remove_diacritics 2` when user searches ASCII (e.g. "cafe" -> "café").
    if (folded === undefined) folded = stripDiacritics(hay);
    if (!folded.includes(stripDiacritics(term))) return false;
  }
  return true;
}

/** Whether a text is one the server's index would find, for a search without that index. */
export function searchMatcher({ clauses, terms }: SearchQuery): (text: string) => boolean {
  if (clauses.length === 0) return (text) => terms.length > 0 && terms.every((term) => text.includes(term));
  // A rare character has two UTF-16 units (`𠮷`), and the index a piece from the middle of it: in a text it is nowhere.
  const whole = clauses.filter(({ text }) => text.isWellFormed());
  const tests = whole.map(({ text, prefix }) => {
    const word = indexed(text);
    const cjk = new RegExp(`^[${CJK}]`, "u").test(word);
    return { word, cjk, alone: cjk ? undefined : new RegExp(`(?<!${WORD})${RegExp.escape(word)}${prefix ? "" : `(?!${WORD})`}`, "v") };
  });
  return (text) => {
    const lower = text.toLowerCase();
    // Almost every text is told by this, without reading it as the index does: a word is there as it is, or in another form.
    let others: boolean | undefined;
    for (const { word, cjk } of tests) {
      if (lower.includes(word)) continue;
      if (cjk) return false;
      others ??= OTHER_FORMS.test(lower);
      if (!others) return false;
    }
    const hay = indexed(text);
    return tests.every(({ word, alone }) => hay.includes(word) && (!alone || alone.test(hay))) && matchesAllTerms(lower, terms);
  };
}

/** Every place of `terms` in `text`, whatever the case and width, in order and without overlaps. */
function marksOf(text: string, patterns: readonly RegExp[]): [number, number][] {
  const probe = foldWidth(text);
  const spans = patterns.flatMap((pattern) => [...probe.matchAll(pattern)].map((m): [number, number] => [m.index, m.index + m[0].length]));
  spans.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged: [number, number][] = [];
  for (const span of spans) {
    const last = merged.at(-1);
    if (last && span[0] <= last[1]) last[1] = Math.max(last[1], span[1]);
    else merged.push(span);
  }
  return merged;
}

/** Builds a ~148-char surrogate-safe centered snippet and exact UTF-16 `[start, end)` highlight spans for all query terms. */
export function buildSnippet(
  plainText: string,
  terms: readonly string[],
  maxLen = 148,
): {
  readonly snippet: string;
  readonly highlights: readonly (readonly [number, number])[];
} {
  // A line break after Chinese punctuation leaves no space: 「好了。下一步」.
  const flat = plainText
    .replace(/\s+/g, " ")
    .replace(/(?<=[。，！？；：、）」』》】]) | (?=[（「『《【])/g, "")
    .trim();
  if (!flat) return { snippet: "", highlights: [] };
  // By pattern, not in a lower-case copy: `.toLowerCase()` changes the length of some (`İ`), and with it the offsets.
  const patterns = [...new Set(terms.map((term) => term.trim()).filter(Boolean))].map((term) => new RegExp(RegExp.escape(term), "gi"));
  const probe = foldWidth(flat);
  const hits = patterns.map((pattern) => probe.search(pattern)).filter((at) => at >= 0);
  const firstHit = hits.length > 0 ? Math.min(...hits) : -1;

  let start = 0;
  let end = Math.min(flat.length, maxLen);
  if (firstHit > 42 && flat.length > maxLen) {
    start = Math.max(0, firstHit - 42);
    end = Math.min(flat.length, start + maxLen);
    if (end - start < maxLen) start = Math.max(0, end - maxLen);
  }
  const snippet = `${start > 0 ? "…" : ""}${safeSlice(flat, start, end)}${end < flat.length ? "…" : ""}`;
  return { snippet, highlights: marksOf(snippet, patterns) };
}

/** What to highlight in a conversation: the query's terms, and what was marked in the snippets it found. Longest first. */
export function highlightTerms(
  query: string,
  hits: readonly { readonly snippet: string; readonly highlights: readonly (readonly [number, number])[] }[],
): string[] {
  const marked = hits.flatMap(({ snippet, highlights }) => highlights.map(([start, end]) => snippet.slice(start, end)));
  const words = [...parseSearchQuery(query).terms, ...marked.map((text) => foldWidth(text).trim().toLowerCase())].filter(Boolean);
  return [...new Set(words)].sort((a, b) => b.length - a.length);
}
