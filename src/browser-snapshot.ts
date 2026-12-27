// A page as the agent reads it: Playwright's outline of it (one line per element, indented under its parent, with the
// refs actions take), without what is typed into password fields, and in parts small enough to answer with.

import { safeSlice } from "./shared/message-format.ts";

/** How much of an outline one answer holds. */
const PART_CHARS = 24_000;

const indent = (line: string): number => line.length - line.trimStart().length;

const collapse = (text: string): string => text.replace(/\s+/g, " ").trim();

/** A value as the outline writes it: quoted where YAML needs that. */
function plain(value: string): string {
  if (!value.startsWith('"')) return value;
  try {
    return JSON.parse(value.replace(/\\x([0-9a-f]{2})/gi, "\\u00$1")) as string;
  } catch {
    return value;
  }
}

/** The outline without `secrets`, what the page's password fields hold: a text box shows its value otherwise. */
export function withoutPasswords(outline: string, secrets: readonly string[]): string {
  const hidden = new Set(secrets.map(collapse).filter(Boolean));
  if (hidden.size === 0) return outline;
  return outline
    .split("\n")
    .map((line) => {
      const field = /^(\s*- textbox\b.*?\[ref=[^\]]+\](?: \[[^\]]+\])*: )(.*)$/.exec(line);
      return field && hidden.has(collapse(plain(field[2]!))) ? `${field[1]}(hidden)` : line;
    })
    .join("\n");
}

/** The lines under `ref` with its own, or nothing when it is not in the outline. */
function subtree(lines: readonly string[], ref: string): string[] | undefined {
  const start = lines.findIndex((line) => line.includes(`[ref=${ref}]`));
  if (start < 0) return undefined;
  const depth = indent(lines[start]!);
  const length = lines.slice(start + 1).findIndex((line) => indent(line) <= depth);
  return lines.slice(start, length < 0 ? undefined : start + 1 + length).map((line) => line.slice(depth));
}

/** A match shows its parent whole when that has no more lines than this: the button beside the text, the rest of a row. */
const ROW_LINES = 20;

/** The lines that hold `query`, each with what is under it, the rest of its row, and what they are under. */
function matching(lines: readonly string[], query: string): string[] {
  const wanted = query.toLowerCase();
  const depth = lines.map(indent);
  const parent: (number | undefined)[] = [];
  /** For each line the first one after it that is not under it. */
  const end = lines.map(() => lines.length);
  const open: number[] = [];
  for (const [index, own] of depth.entries()) {
    while (open.length > 0 && depth[open.at(-1)!]! >= own) end[open.pop()!] = index;
    parent.push(open.at(-1));
    open.push(index);
  }
  const keep = new Set<number>();
  /** The part kept last: a match inside it adds nothing. */
  let whole = { from: 0, to: 0 };
  for (const [index, line] of lines.entries()) {
    if (!line.toLowerCase().includes(wanted)) continue;
    const above = parent[index];
    const top = above !== undefined && end[above]! - above <= ROW_LINES ? above : index;
    for (let at = above; at !== undefined && !keep.has(at); at = parent[at]) keep.add(at);
    if (top >= whole.from && end[top]! <= whole.to) continue;
    whole = { from: top, to: end[top]! };
    for (let at = whole.from; at < whole.to; at += 1) keep.add(at);
  }
  return lines.filter((_line, index) => keep.has(index));
}

/** The lines asked for, or nothing when `scopeRef` is not in the outline. */
export function outlineLines(outline: string, { query, scopeRef }: { readonly query?: string; readonly scopeRef?: string } = {}): string[] | undefined {
  const lines = scopeRef ? subtree(outline.split("\n"), scopeRef) : outline.split("\n");
  return lines && query ? matching(lines, query) : lines;
}

/** As many lines from `from` on as one answer holds, and the line the next part starts at. */
export function outlinePart(lines: readonly string[], from = 0, max = PART_CHARS): { readonly text: string; readonly next?: number } {
  let end = from;
  let size = 0;
  while (end < lines.length && (end === from || size + lines[end]!.length < max)) {
    size += lines[end]!.length + 1;
    end += 1;
  }
  const text = safeSlice(lines.slice(from, end).join("\n"), 0, max);
  return end < lines.length ? { text, next: end } : { text };
}
