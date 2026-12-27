// What a language is called and its mark, for the line over a piece of code. The names are Shiki's, the marks Simple
// Icons (CC0). A mark without a color is black and follows the text. A color too near the line's ground in one theme is
// moved there in lightness only (at least 3 to 1 in light, 2.2 for a yellow; 4.2 in dark).
import LANGUAGES from "./codeLanguages.json";

export interface CodeMark {
  readonly path: string;
  /** In px, if not the usual 14: a full square is drawn smaller and a wide mark larger, so all look the same size. */
  readonly size?: number;
  readonly color?: string;
  /** Its color in the dark theme, if another. */
  readonly dark?: string;
  /** What shows through its cut-out letters: white on TypeScript's blue in both themes, not the line's ground. */
  readonly plate?: { readonly path: string; readonly color: string };
}

interface CodeLanguage {
  /** Absent when the code says no language. */
  readonly name?: string;
  /** Said to be plain text. */
  readonly plain?: boolean;
  readonly mark?: CodeMark;
}

const PLAIN = new Set(["text", "txt", "plain", "plaintext", "log"]);
const aliases = new Map(Object.entries(LANGUAGES.aliases));
const names = new Map(Object.entries(LANGUAGES.names));
const markOf = new Map(Object.entries(LANGUAGES.markOf));
const marks = new Map<string, CodeMark>(Object.entries(LANGUAGES.marks));

/** From a fence's language or a file's extension; without a language, from the file's name. */
export function codeLanguage(language: string | undefined, filename = ""): CodeLanguage {
  const base = filename.slice(filename.lastIndexOf("/") + 1);
  const written = language || (/^dockerfile/i.test(base) ? "dockerfile" : base.includes(".") ? base.slice(base.lastIndexOf(".") + 1) : "");
  const key = written.toLowerCase();
  if (!key) return {};
  if (PLAIN.has(key)) return { plain: true };
  const id = aliases.get(key) ?? key;
  return { name: names.get(id) ?? written, mark: marks.get(markOf.get(id) ?? "") };
}
