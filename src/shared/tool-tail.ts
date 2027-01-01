import { cut } from "./message-format.ts";
import { terminalText } from "./terminal-text.ts";

const TAIL_CHARS = 160;

/** The last non-empty line a running tool printed so far (ANSI stripped, cut), shown as its live status. */
export function toolOutputTail(partial: unknown): string | undefined {
  const content = (partial as { content?: unknown } | undefined)?.content;
  if (!Array.isArray(content)) return undefined;
  for (let i = content.length - 1; i >= 0; i--) {
    const block = content[i] as { type?: unknown; text?: unknown } | undefined;
    if (block?.type !== "text" || typeof block.text !== "string") continue;
    const lines = block.text.slice(-4096).split(/\r?\n|\r/);
    for (let j = lines.length - 1; j >= 0; j--) {
      const line = terminalText(lines[j]!).trim();
      const whole = line && cut(line, TAIL_CHARS).replace(/[\uD800-\uDFFF]/gu, "");
      if (whole) return whole;
    }
  }
  return undefined;
}
