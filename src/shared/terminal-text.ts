// What a command prints, as text to read: without the codes that color it, make links and move the cursor in a
// terminal. Every place that shows a person or a model such output takes it from here. Pure: no Node imports.

const ESC = "\\u001b";
/**
 * In this order: a command with a text of its own (a link, a window title), up to its end or, unfinished, its line's; a
 * color or a cursor move, also one cut off at the end of the text; any other code (`ESC ( B`, `ESC =`).
 */
const CODES = new RegExp(
  `${ESC}[\\]PX^_][^\\u0007${ESC}\\u009c\\r\\n]*(?:\\u0007|${ESC}\\\\|\\u009c)?|${ESC}\\[[0-?]*[ -/]*(?:[@-~]|$)|${ESC}[ -/]*[0-~]`,
  "g",
);

export const terminalText = (output: string): string => (output.includes("\u001b") ? output.replace(CODES, "") : output);
