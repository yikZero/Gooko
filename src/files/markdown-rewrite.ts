// AST-based Markdown target extraction and rewriting built on `mdast-util-from-markdown` (same CommonMark/micromark
// parser as Desktop's Streamdown). Preserves code blocks, inline code, tables, blockquotes, and `#L10-L20` fragments.
import { fromMarkdown, type Handle } from "mdast-util-from-markdown";
import { type ParsedGookoUri, parseGookoUri } from "../shared/gooko-uri.ts";
import { isLocalTarget, unwrapTarget } from "../shared/local-target.ts";
import { FILE_ID_RE, type FileObject } from "./types.ts";

interface Span {
  readonly start: number;
  readonly end: number;
}

/** A link or an image as a whole, and its words (an image's are its description); without them when it has none. */
interface Shown extends Span {
  readonly words?: Span | undefined;
}

export interface MarkdownTargetHit {
  /** Decoded semantic target text (from mdast `node.url` or decoded HTML attr) used for path/URI resolution. */
  readonly target: string;
  /** Whether the target is embedded as an image (`markdown_media`) or linked (`markdown_file`). */
  readonly role: "markdown_media" | "markdown_file";
  /** Byte/char start offset of the replaceable destination span in the source string. */
  readonly start: number;
  /** Byte/char end offset (exclusive) of the replaceable destination span in the source string. */
  readonly end: number;
  /** The link read, when the model itself wrote a `gooko:` URI (after entity/escape decoding). */
  readonly gookoUri?: ParsedGookoUri | undefined;
  /** Where the page shows it: the link or image it is in, or for a definition every one that names it. */
  readonly shown: readonly Shown[];
  /** Syntactic form of the hit, so rewriters emit valid syntax for autolinks and HTML attributes. */
  readonly syntax: "markdown" | "autolink" | "html";
}

export type RewrittenTarget =
  | { readonly kind: "file"; readonly file: FileObject; readonly fragment?: string }
  | { readonly kind: "dir"; readonly realPath: string }
  | { readonly kind: "live"; readonly realPath: string; readonly fragment?: string }
  /** A link to a task, which says the task's title; an image of one becomes that link too. */
  | { readonly kind: "task"; readonly id: string; readonly title: string }
  /** No link: only its words stay, and one without words is as with `drop`. */
  | { readonly kind: "words" }
  | { readonly kind: "drop" };

export interface RewriteMarkdownResult {
  readonly text: string;
  readonly files: Readonly<Record<string, FileObject>>;
  readonly embeddedFileIds: readonly string[];
}

const LINE_FRAGMENT_RE = /#L?\d+(?:-L?\d+)?$/i;
const COLON_LINE_RE = /:(\d+)(?::\d+)?(?:-(\d+))?$/;
const FAST_PATH_RE = /\]\(|]:|<img\b|<a\b|<[a-z][a-z0-9+.-]*:/i;

/** Encodes a filesystem path for `gooko://fs?path=...`, also percent-encoding `(` `)` `'` `*` `!` so CommonMark links never break. */
export function encodeGookoFsPath(path: string): string {
  return encodeURIComponent(path).replace(/[()'*!]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** Extracts an optional `#L10` or `#L10-L20` (or `:42` / `:10-20` normalized to `#L...`) fragment from a target. */
export function extractLineFragment(target: string): string | undefined {
  const cleaned = unwrapTarget(target);
  const hashMatch = LINE_FRAGMENT_RE.exec(cleaned);
  if (hashMatch) return hashMatch[0];
  const beforeQuery = cleaned.split(/[?#]/)[0] ?? cleaned;
  const colonMatch = COLON_LINE_RE.exec(beforeQuery);
  if (!colonMatch) return undefined;
  return colonMatch[2] ? `#L${colonMatch[1]}-L${colonMatch[2]}` : `#L${colonMatch[1]}`;
}

interface MdastNode {
  readonly type: string;
  readonly url?: string;
  readonly referenceType?: string;
  readonly identifier?: string;
  readonly value?: string;
  readonly position?: {
    readonly start?: { readonly offset?: number };
    readonly end?: { readonly offset?: number };
  };
  readonly children?: readonly MdastNode[];
}

function decodeHtmlEntities(input: string): string {
  if (!input.includes("&")) return input;
  return input.replace(/&(#x[0-9a-f]+|#[0-9]+|colon|amp|lt|gt|quot|apos);/gi, (full, body: string) => {
    const lower = body.toLowerCase();
    if (lower === "colon") return ":";
    if (lower === "amp") return "&";
    if (lower === "lt") return "<";
    if (lower === "gt") return ">";
    if (lower === "quot") return '"';
    if (lower === "apos") return "'";
    const code = lower.startsWith("#x") ? Number.parseInt(lower.slice(2), 16) : Number.parseInt(lower.slice(1), 10);
    if (!Number.isInteger(code) || code <= 0 || code > 0x10ffff) return full;
    try {
      return String.fromCodePoint(code);
    } catch {
      return full;
    }
  });
}

/** The tree, and where the destination of each link, image and definition in it stands in the source (with its `<` `>`). */
function parseWithDestinations(markdown: string): { readonly tree: MdastNode; readonly destinations: ReadonlyMap<object, Span> } {
  const destinations = new Map<object, Span>();
  const note: Handle = function (token) {
    destinations.set(this.stack.at(-1)!, { start: token.start.offset, end: token.end.offset });
  };
  const tree = fromMarkdown(markdown, { mdastExtensions: [{ enter: { resourceDestination: note, definitionDestination: note } }] });
  return { tree, destinations };
}

/** A Markdown link or image as a whole and its words; `destination` is where its address stands, when it has one of its own. */
function shownOf(source: string, node: MdastNode, destination?: Span): Shown | undefined {
  const start = node.position?.start?.offset;
  const end = node.position?.end?.offset;
  if (start === undefined || end === undefined) return undefined;
  if (node.type === "link" || node.type === "linkReference") {
    const words = { start: node.children?.at(0)?.position?.start?.offset ?? start + 1, end: node.children?.at(-1)?.position?.end?.offset ?? start + 1 };
    return { start, end, words };
  }
  // An image's description is no node of its own: from after `![` to the `]` before the address or the name.
  const last = destination ? source.lastIndexOf("](", destination.start - 2) : node.referenceType === "shortcut" ? end - 1 : source.lastIndexOf("][", end - 3);
  return { start, end, words: { start: start + 2, end: Math.max(start + 2, last) } };
}

/** A target the server may rewrite: a path on the host, or a `gooko:` link the model wrote. Undefined for any other. */
function rewritable(raw: string): Pick<MarkdownTargetHit, "target" | "gookoUri"> | undefined {
  const target = unwrapTarget(raw);
  if (!target) return undefined;
  const gookoUri = parseGookoUri(target);
  return gookoUri || isLocalTarget(target) ? { target, gookoUri } : undefined;
}

/** An `<a>` with its closing tag, before `limit` and the next `<a>`: what is between them are its words. */
function anchorElement(source: string, start: number, tagEnd: number, limit: number): Shown[] {
  const tags = /<\/a\s*>|<a(?=[\s/>])/gi;
  tags.lastIndex = tagEnd;
  const next = tags.exec(source);
  if (!next?.[0].endsWith(">") || tags.lastIndex > limit) return [];
  return [{ start, end: tags.lastIndex, words: { start: tagEnd, end: next.index } }];
}

/**
 * Quote-aware HTML tag & attribute scanner directly on `source[start..end]` so blockquote prefixes never drift offsets.
 * `limit`: where what the HTML stands in ends; a closing tag in running text is a piece of its own.
 */
function scanHtmlSliceTargets(source: string, sliceStart: number, sliceEnd: number, limit: number, hits: MarkdownTargetHit[]): void {
  let i = sliceStart;
  while (i < sliceEnd) {
    const lt = source.indexOf("<", i);
    if (lt === -1 || lt >= sliceEnd) break;
    i = lt + 1;
    if (i >= sliceEnd || source[i] === "/" || source[i] === "!") continue;

    const tagStart = i;
    while (i < sliceEnd && /[a-z0-9]/i.test(source[i]!)) i += 1;
    const tag = source.slice(tagStart, i).toLowerCase();
    const isTargetTag = tag === "img" || tag === "a";
    const wantAttr = tag === "img" ? "src" : "href";
    if (!isTargetTag || (i < sliceEnd && !/[\s/>]/.test(source[i]!))) continue;

    let found: Pick<MarkdownTargetHit, "target" | "gookoUri" | "start" | "end"> | undefined;
    let alt: Span | undefined;
    // The first of a name counts, as in a browser.
    const seen = new Set<string>();
    // Parse attributes up to closing `>`, respecting quoted values that may contain `>`.
    while (i < sliceEnd) {
      while (i < sliceEnd && /\s/.test(source[i]!)) i += 1;
      if (i >= sliceEnd) break;
      if (source[i] === ">") {
        i += 1;
        break;
      }
      if (source[i] === "/" && source[i + 1] === ">") {
        i += 2;
        break;
      }

      // Read attribute name
      const nameStart = i;
      while (i < sliceEnd && !/[\s=/>]/.test(source[i]!)) i += 1;
      const attrName = source.slice(nameStart, i).toLowerCase();
      if (!attrName) {
        i += 1;
        continue;
      }

      while (i < sliceEnd && /\s/.test(source[i]!)) i += 1;
      if (source[i] !== "=") continue;
      i += 1;
      while (i < sliceEnd && /\s/.test(source[i]!)) i += 1;
      if (i >= sliceEnd) break;

      let valStart: number;
      let valEnd: number;
      const quote = source[i];
      if (quote === '"' || quote === "'") {
        i += 1;
        valStart = i;
        while (i < sliceEnd && source[i] !== quote) i += 1;
        valEnd = i;
        if (i < sliceEnd) i += 1;
      } else {
        valStart = i;
        while (i < sliceEnd && !/[\s>]/.test(source[i]!)) i += 1;
        valEnd = i;
      }

      if (seen.has(attrName)) continue;
      seen.add(attrName);
      if (valEnd <= valStart) continue;
      if (tag === "img" && attrName === "alt") alt = { start: valStart, end: valEnd };
      if (attrName !== wantAttr) continue;
      const target = rewritable(decodeHtmlEntities(source.slice(valStart, valEnd)).trim());
      if (target) found = { ...target, start: valStart, end: valEnd };
    }
    if (!found) continue;
    if (tag === "img") hits.push({ ...found, role: "markdown_media", syntax: "html", shown: [{ start: lt, end: i, words: alt }] });
    else hits.push({ ...found, role: "markdown_file", syntax: "html", shown: anchorElement(source, lt, i, limit) });
  }
}

/**
 * Extracts all local-path and `gooko:` destinations from Markdown outside code blocks/spans using `mdast-util-from-markdown`.
 * Returns hits sorted by source offset.
 */
export function extractMarkdownTargets(markdown: string): MarkdownTargetHit[] {
  if (!markdown || !FAST_PATH_RE.test(markdown)) return [];
  const { tree, destinations } = parseWithDestinations(markdown);
  /** The links and images that name a definition, by its identifier. */
  const references = new Map<string, Shown[]>();
  const imageRefIds = new Set<string>();
  const collectReferences = (node: MdastNode): void => {
    if ((node.type === "imageReference" || node.type === "linkReference") && typeof node.identifier === "string") {
      const id = node.identifier.toLowerCase();
      if (node.type === "imageReference") imageRefIds.add(id);
      const shown = shownOf(markdown, node);
      if (shown) references.set(id, [...(references.get(id) ?? []), shown]);
    }
    if (node.children) for (const child of node.children) collectReferences(child);
  };
  collectReferences(tree);

  const hits: MarkdownTargetHit[] = [];
  const walk = (node: MdastNode, parent: MdastNode): void => {
    if (node.type === "code" || node.type === "inlineCode") return;
    const start = node.position?.start?.offset;
    const end = node.position?.end?.offset;

    if ((node.type === "image" || node.type === "link") && typeof start === "number" && typeof end === "number") {
      // CommonMark autolink `<scheme:...>` starts with `<` and ends with `>`
      if (node.type === "link" && markdown[start] === "<" && markdown[end - 1] === ">") {
        const semanticTarget = typeof node.url === "string" ? node.url : markdown.slice(start + 1, end - 1);
        const found = rewritable(semanticTarget);
        if (found) {
          hits.push({
            ...found,
            role: "markdown_file",
            start,
            end,
            syntax: "autolink",
            shown: [{ start, end }],
          });
        }
      } else {
        const span = destinations.get(node);
        // mdast's decoded `node.url`, so entity/escape obfuscations (`gooko&#58;//...`, `\(`) are always caught.
        const found = span && rewritable(node.url ?? "");
        if (found) {
          const shown = shownOf(markdown, node, span);
          hits.push({ ...found, role: node.type === "image" ? "markdown_media" : "markdown_file", ...span, syntax: "markdown", shown: shown ? [shown] : [] });
        }
      }
    } else if (node.type === "definition") {
      const span = destinations.get(node);
      const found = span && rewritable(node.url ?? "");
      const id = node.identifier?.toLowerCase() ?? "";
      // Of two definitions of a name the first is the one its links lead to.
      const shown = references.get(id) ?? [];
      references.delete(id);
      if (found) hits.push({ ...found, role: imageRefIds.has(id) ? "markdown_media" : "markdown_file", ...span, syntax: "markdown", shown });
    } else if (node.type === "html" && typeof start === "number" && typeof end === "number") {
      // A block of HTML is one piece; in running text each tag is one, in the paragraph that holds it.
      const block = parent.type === "root" || parent.type === "blockquote" || parent.type === "listItem";
      scanHtmlSliceTargets(markdown, start, end, block ? end : (parent.position?.end?.offset ?? end), hits);
    }

    if (node.children) for (const child of node.children) walk(child, node);
  };
  walk(tree, tree);
  return hits.sort((a, b) => a.start - b.start);
}

const MARKS_RE = /[\\`*_[\]<>&!#~|$]/g;
/** A link to a task under its title, where every mark is only a character: also in a table's cell, beside math, or between HTML tags. */
function taskLink(id: string, title: string, syntax: MarkdownTargetHit["syntax"]): string {
  const uri = `gooko://tasks/${id}`;
  if (syntax === "html") return `<a href="${uri}">${title.replace(MARKS_RE, (mark) => `&#${mark.charCodeAt(0)};`)}</a>`;
  return `[${title.replace(MARKS_RE, "\\$&")}](${uri})`;
}

/**
 * Single-pass AST offset rewriter: replaces resolved local/gooko targets with canonical `gooko://files/<id>` or
 * `gooko://fs?kind=...&path=...` URIs, returning the rewritten text, file metadata map, and ordered `embeddedFileIds`.
 */
export function rewriteMarkdownTargets(markdown: string, resolveHit: (hit: MarkdownTargetHit) => RewrittenTarget | undefined): RewriteMarkdownResult {
  const hits = extractMarkdownTargets(markdown);
  if (hits.length === 0) return { text: markdown, files: {}, embeddedFileIds: [] };

  const files: Record<string, FileObject> = {};
  const embeddedSet = new Set<string>();
  const embeddedFileIds: string[] = [];
  const edits: { readonly start: number; readonly end: number; readonly replacement: string }[] = [];

  for (const hit of hits) {
    const resolved = resolveHit(hit);
    if (!resolved) continue;
    if (resolved.kind === "task") {
      for (const { start, end } of hit.shown) edits.push({ start, end, replacement: taskLink(resolved.id, resolved.title, hit.syntax) });
      continue;
    }
    if (resolved.kind === "words") {
      for (const { start, end, words } of hit.shown)
        if (words) edits.push({ start, end: words.start, replacement: "" }, { start: words.end, end, replacement: "" });
      // Its address goes below, also where it is not in what was taken out: a definition's.
    }
    let uri: string;
    if (resolved.kind === "file") {
      const id = resolved.file.id.toLowerCase();
      if (!FILE_ID_RE.test(id)) continue;
      const frag = resolved.fragment ?? extractLineFragment(hit.target);
      uri = frag ? `gooko://files/${id}${frag}` : `gooko://files/${id}`;
      files[id] = resolved.file;
      if (hit.role === "markdown_media" && !embeddedSet.has(id)) {
        embeddedSet.add(id);
        embeddedFileIds.push(id);
      }
    } else if (resolved.kind === "dir") {
      uri = `gooko://fs?kind=dir&path=${encodeGookoFsPath(resolved.realPath)}`;
    } else if (resolved.kind === "live") {
      const frag = resolved.fragment ?? extractLineFragment(hit.target);
      const base = `gooko://fs?kind=file&path=${encodeGookoFsPath(resolved.realPath)}`;
      uri = frag ? `${base}${frag}` : base;
    } else {
      // Untrusted/invalid `gooko://` scheme: neutralize so it is never rendered as a clickable link.
      let replacement = "#";
      if (hit.syntax === "autolink") {
        let ticks = "`";
        while (hit.target.includes(ticks)) ticks += "`";
        const pad = hit.target.startsWith("`") || hit.target.endsWith("`") ? " " : "";
        replacement = `${ticks}${pad}${hit.target}${pad}${ticks}`;
      }
      edits.push({ start: hit.start, end: hit.end, replacement });
      continue;
    }
    const replacement = hit.syntax === "autolink" ? `<${uri}>` : uri;
    edits.push({ start: hit.start, end: hit.end, replacement });
  }

  if (edits.length === 0) return { text: markdown, files, embeddedFileIds };

  let cursor = 0;
  let out = "";
  for (const edit of edits.sort((a, b) => a.start - b.start)) {
    if (edit.start < cursor) continue;
    out += markdown.slice(cursor, edit.start) + edit.replacement;
    cursor = edit.end;
  }
  out += markdown.slice(cursor);
  return { text: out, files, embeddedFileIds };
}
