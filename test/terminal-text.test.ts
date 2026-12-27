// The codes in what a command prints (src/shared/terminal-text.ts), as tools really print them, whole and cut off.
import assert from "node:assert/strict";
import { test } from "node:test";
import { terminalText } from "../src/shared/terminal-text.ts";

test("only the words of a command's output are left", () => {
  const link = (end: string) => `\u001b]8;;https://example.com${end}PR 12\u001b]8;;${end}`;
  const cases: Record<string, readonly [printed: string, read: string]> = {
    "a color": ["\u001b[1;32mok\u001b[0m", "ok"],
    "a color with colons": ["\u001b[38:2::1:2:3mok\u001b[m", "ok"],
    "a cleared line and a hidden cursor": ["\u001b[2K\u001b[1G\u001b[?25lok", "ok"],
    "a link ended by BEL": [link("\u0007"), "PR 12"],
    "a link ended by ESC \\": [link("\u001b\\"), "PR 12"],
    "a window title": ["\u001b]0;build\u0007ok", "ok"],
    "a character set and a keypad mode": ["\u001b(Bok\u001b=1", "ok1"],
    "a color cut off at the end": ["ok\u001b[38;5", "ok"],
    "a link cut off, which takes no later line with it": ["a\u001b]8;;https://exa\nb", "a\nb"],
    "brackets that are text": ["[32m] a[0]", "[32m] a[0]"],
  };
  for (const [name, [printed, read]] of Object.entries(cases)) assert.equal(terminalText(printed), read, name);
});
