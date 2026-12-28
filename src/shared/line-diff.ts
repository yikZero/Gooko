// What changed between two texts, by lines, as short pieces for a person to glance at (a receipt's hover card).
import { safeSlice, safeTail } from "./message-format.ts";

export interface TextChange {
  readonly removed?: string;
  readonly added?: string;
}

/** Above this many line pairs the middle is shown as one piece: comparing them all would hold the server up. */
const MAX_PAIRS = 1_000_000;
/** How much of a long line stays on each side of what changed in it. */
const AROUND = 24;

const linesOf = (text: string): string[] => (text.trim() ? text.replace(/\r\n/g, "\n").trimEnd().split("\n") : []);

/** The same long line with a few words changed: only those, with a little around them. */
function closeUp(removed: string, added: string): TextChange {
  let start = 0;
  while (start < removed.length && start < added.length && removed[start] === added[start]) start += 1;
  let end = 0;
  while (end < removed.length - start && end < added.length - start && removed.at(-1 - end) === added.at(-1 - end)) end += 1;
  const cut = (line: string) => {
    const from = Math.max(0, start - AROUND);
    const to = Math.min(line.length, line.length - end + AROUND);
    const tail = safeTail(line, line.length - from);
    return `${from > 0 ? "…" : ""}${safeSlice(tail, 0, to - from)}${to < line.length ? "…" : ""}`;
  };
  return { removed: cut(removed), added: cut(added) };
}

/** The pieces of `after` that differ from `before`, in order. */
export function lineChanges(before: string, after: string): TextChange[] {
  const a = linesOf(before);
  const b = linesOf(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let aEnd = a.length;
  let bEnd = b.length;
  while (aEnd > start && bEnd > start && a[aEnd - 1] === b[bEnd - 1]) {
    aEnd -= 1;
    bEnd -= 1;
  }
  const out: TextChange[] = [];
  const push = (removed: readonly string[], added: readonly string[]) => {
    if (removed.length === 1 && added.length === 1) out.push(closeUp(removed[0]!, added[0]!));
    else if (removed.some((line) => line.trim()) || added.some((line) => line.trim()))
      out.push({ ...(removed.length ? { removed: removed.join("\n") } : {}), ...(added.length ? { added: added.join("\n") } : {}) });
  };
  const n = aEnd - start;
  const m = bEnd - start;
  if (n * m > MAX_PAIRS) {
    push(a.slice(start, aEnd), b.slice(start, bEnd));
    return out;
  }
  // The longest run of lines both have, counted from the end: `same[i][j]` for what is left from i and j on.
  const same = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      same[i]![j] = a[start + i] === b[start + j] ? same[i + 1]![j + 1]! + 1 : Math.max(same[i + 1]![j]!, same[i]![j + 1]!);
    }
  }
  let removed: string[] = [];
  let added: string[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[start + i] === b[start + j]) {
      push(removed, added);
      removed = [];
      added = [];
      i += 1;
      j += 1;
    } else if (j >= m || (i < n && same[i + 1]![j]! >= same[i]![j + 1]!)) removed.push(a[start + i++]!);
    else added.push(b[start + j++]!);
  }
  push(removed, added);
  return out;
}
