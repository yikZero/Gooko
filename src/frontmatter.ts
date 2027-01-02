// Shared Markdown YAML frontmatter parser for project actions and Agent Skills.
import { isMap, isScalar, parseDocument, parse as parseYaml, stringify } from "yaml";

export interface ParsedFrontmatter {
  readonly data: Readonly<Record<string, unknown>>;
  readonly body: string;
}

// A fence line may end in spaces or tabs, and the block may be empty, as Pi's own parser reads them.
const FRONTMATTER_RE = /^---[ \t]*\n(?:([\s\S]*?)\n)?---[ \t]*(?:\n([\s\S]*))?$/;

/**
 * Splits optional YAML frontmatter (`--- ... ---`) from a Markdown body. Reads what Pi reads (a leading BOM; CRLF or
 * CR line ends), but malformed YAML falls back to empty metadata, where Pi throws, and the body keeps its leading
 * spaces (docs/pi-reuse.md).
 */
export function parseFrontmatter(raw: string): ParsedFrontmatter {
  const normalized = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const match = FRONTMATTER_RE.exec(normalized);
  if (!match) {
    return { data: {}, body: normalized.replace(/^\n+/, "").replace(/\n+$/, "") };
  }
  const front = match[1] ?? "";
  const body = (match[2] ?? "").replace(/^\n+/, "").replace(/\n+$/, "");
  try {
    const parsed: unknown = parseYaml(front);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const normalizedKeys: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(parsed)) {
        normalizedKeys[key.toLowerCase()] = value;
      }
      return { data: normalizedKeys, body };
    }
  } catch {
    // Malformed frontmatter falls back to empty metadata while preserving the body.
  }
  return { data: {}, body };
}

/**
 * The frontmatter without `keys` (compared in lowercase), to stand under other lines: empty when there is none, or none
 * that reads. As it is written, its comments too; its values alone where that would not read there (written as
 * `{a: b}`, with a tag of its own, or naming an anchor of what was taken out).
 */
export function otherFrontmatter(raw: string, keys: readonly string[]): string {
  const document = frontmatterDocument(raw);
  if (!document || document.errors.length > 0 || !isMap(document.contents)) return "";
  const stays = (key: unknown) => !keys.includes(String(key).toLowerCase());
  const values = Object.entries(document.toJS() as Record<string, unknown>).filter(([key]) => stays(key));
  document.contents.items = document.contents.items.filter((pair) => stays(isScalar(pair.key) ? pair.key.value : pair.key));
  if (document.contents.items.length === 0) return "";
  try {
    const written = document.toString({ lineWidth: 0 }).trimEnd();
    if (parseDocument(`above: it\n${written}`).errors.length === 0) return written;
  } catch {
    // An alias to what was taken out cannot be written.
  }
  return stringify(Object.fromEntries(values), { lineWidth: 0 }).trimEnd();
}

/** Whether the frontmatter is YAML that reads (or there is none). */
export const readableFrontmatter = (raw: string): boolean => (frontmatterDocument(raw)?.errors.length ?? 0) === 0;

const frontmatterDocument = (raw: string) => {
  const front = FRONTMATTER_RE.exec(raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n"))?.[1];
  return front === undefined ? undefined : parseDocument(front);
};

export function frontmatterString(data: Readonly<Record<string, unknown>>, key: string): string {
  const value = data[key.toLowerCase()];
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}
