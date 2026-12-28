// Fenced code blocks in Markdown, read the way CommonMark reads them: a line starting with three or more backticks or
// tildes opens one (a backtick fence has no backtick after it, else it is inline code), and only a line of the same
// character, at least as long and with nothing else on it, closes it. One still open runs to the end, as while a reply
// streams. Any indentation counts, and a
// list mark before an opening one, so a fence inside a list item does too. Pure: the server and the desktop share it. iOS
// has the same rule in apps/ios/Gooko/Store/MarkdownFences.swift; both run test/fixtures/markdown-fences.json.

// No `$`: a line may still end in `\r`.
const OPENING = /^\s*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*(`{3,}|~{3,})(.*)/;

/** The fence open after `line`: its opening marker (` ``` `, `~~~~`, …), or undefined outside code. */
export function nextFence(open: string | undefined, line: string): string | undefined {
  if (open) {
    const trimmed = line.trim();
    return trimmed.length >= open.length && trimmed === open[0]!.repeat(trimmed.length) ? undefined : open;
  }
  const match = OPENING.exec(line);
  if (!match || (match[1]![0] === "`" && match[2]!.includes("`"))) return undefined;
  return match[1];
}

/** The fence open after all the lines of `text`, as `nextFence` says it. */
export function openFence(open: string | undefined, text: string): string | undefined {
  let state = open;
  for (const line of text.split("\n")) state = nextFence(state, line);
  return state;
}

/** A reader fed the lines in order: true for each line of a fenced block, its fence lines included. */
export function fenceReader(): (line: string) => boolean {
  let open: string | undefined;
  return (line) => {
    const inside = open !== undefined;
    open = nextFence(open, line);
    return inside || open !== undefined;
  };
}

/** `text` with the lines of its fenced blocks emptied (the line count stays). */
export function withoutFencedBlocks(text: string): string {
  if (!text.includes("```") && !text.includes("~~~")) return text;
  const inFence = fenceReader();
  return text
    .split("\n")
    .map((line) => (inFence(line) ? "" : line))
    .join("\n");
}
