// Gooko's own links in Markdown: `gooko://files/<id>` (a kept file), `gooko://fs?kind=...&path=...` (a live file or
// folder on the host), `gooko://tasks/<id>` (a task, src/tasks/links.ts) and `gooko://pending?...` (the desktop's, for a
// target still being written). And those that open the apps from outside (a browser, Raycast, a shortcut): a task's,
// `gooko://assistants/<id>` and `gooko://new?prompt=...&project=...`. Read here for the server and the desktop app; iOS
// reads them the same way (`GookoURI` in apps/ios/Gooko/Network/FileObject.swift), held to it by
// test/fixtures/gooko-uris.json, the cases both run. Those of files are written by src/files/markdown-rewrite.ts, those of
// tasks by the model.
import type { FileObject } from "../protocol.ts";
import { isConversationId, isLongTermId } from "./conversation-ids.ts";
import { fenceReader } from "./markdown-fences.ts";
import { safeSlice } from "./message-format.ts";

/** A kept file's id: the SHA-256 of its bytes. */
export const FILE_ID_RE = /^[0-9a-f]{64}$/;
const LINE_FRAGMENT_RE = /^#L?(\d+)(?:-L?(\d+))?$/i;
/** A `gooko://files`, `gooko://fs` or `gooko://tasks` link inside a text, as a pattern to build on (case-insensitive). */
export const GOOKO_URI_PATTERN = String.raw`gooko://(?:files/[0-9a-f]{64}(?:#L?\d+(?:-L?\d+)?)?|fs/?\?[^\s)>\]"']+|tasks/[a-z0-9_-]+)`;
/** A Markdown link to a task (group 2: its words). */
const TASK_LINK = String.raw`\[((?:\\.|[^\[\]\\])*)\]\(gooko://tasks/[a-z0-9_-]+\)`;
// A code span (group 1: its backticks) or a link. The span comes first, so a link inside one is not read as a link.
const CODE_SPAN_OR_URI_RE = new RegExp(`(?<!\`)(\`+)(?!\`).*?(?<!\`)\\1(?!\`)|${TASK_LINK}|${GOOKO_URI_PATTERN}`, "gi");

/** The most a `gooko://new` link puts in the message, in UTF-16 units. */
export const LINK_PROMPT_MAX = 8000;
// What a reader would not see: control and format characters, tags, fillers. An emoji's own joiner and selector stay.
const UNSEEN_RE =
  /(?!\uFE0F|\u200D|[\n\t])[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]|(?<!\uFE0F|[\p{Extended_Pictographic}\p{Emoji_Modifier}])\u200D|\u200D(?!\p{Extended_Pictographic})/gu;

/** Text any web page may have put in a link, as a person may be shown it: nothing in it is there without being seen. */
const seenText = (raw: string): string =>
  raw
    .replace(/\r\n?|[\u2028\u2029]/g, "\n")
    .replace(UNSEEN_RE, "")
    .trim();

/** What a new task starts with, when a link says so. */
export interface NewTaskLink {
  readonly prompt: string;
  /** There was more: `prompt` ends at `LINK_PROMPT_MAX`. */
  readonly cut?: true;
  /** A project's id or its name (`projectNamed`). */
  readonly project?: string;
}

/** The project a `gooko://new` link names, by its id or by its name in any case. */
export function projectNamed<P extends { readonly id: string; readonly title: string }>(projects: readonly P[], named: string): P | undefined {
  const name = named.toLowerCase();
  return projects.find((project) => project.id === named) ?? projects.find((project) => project.title.toLowerCase() === name);
}

/** The link that opens a conversation from anywhere: a task's or an assistant's. */
export const conversationLink = (id: string): string => `gooko://${isLongTermId(id) ? "assistants" : "tasks"}/${id}`;

interface LineFragment {
  /** The fragment as written, `#` included. */
  readonly fragment?: string;
  readonly line?: number;
  readonly lineEnd?: number;
}

export type ParsedGookoUri =
  | ({ readonly kind: "file"; readonly id: string } & LineFragment)
  | ({ readonly kind: "fs"; readonly path: string; readonly fsKind?: "file" | "dir" } & LineFragment)
  | { readonly kind: "task"; readonly id: string }
  /** Its conversation's id, as a task's is: a person's own Gooko or another assistant. */
  | { readonly kind: "assistant"; readonly id: string }
  | ({ readonly kind: "new" } & NewTaskLink)
  | { readonly kind: "pending"; readonly targetKind: "img" | "link"; readonly name: string }
  | { readonly kind: "unknown" };

function parseLineFragment(hash: string): LineFragment {
  const match = LINE_FRAGMENT_RE.exec(hash);
  if (!match) return {};
  const line = Number(match[1]);
  const lineEnd = match[2] ? Number(match[2]) : undefined;
  return {
    fragment: hash,
    ...(line > 0 ? { line } : {}),
    ...(lineEnd !== undefined && line > 0 && lineEnd >= line ? { lineEnd } : {}),
  };
}

/**
 * Any `gooko:` URI (case-insensitive) as what it names; undefined for any other link. One it cannot read is `unknown`,
 * so it is never opened. Says nothing about access: a URI the model wrote still goes through the owner checks.
 */
export function parseGookoUri(raw: string): ParsedGookoUri | undefined {
  const trimmed = raw.trim();
  if (!/^gooko:/i.test(trimmed)) return undefined;
  const unknown = { kind: "unknown" } as const;
  const url = URL.parse(trimmed);
  if (!url) return unknown;
  const id = url.pathname.replace(/^\/+/, "").toLowerCase();
  switch (url.hostname.toLowerCase()) {
    case "files":
      return FILE_ID_RE.test(id) ? { kind: "file", id, ...parseLineFragment(url.hash) } : unknown;
    case "fs": {
      const path = url.searchParams.get("path");
      const kind = url.searchParams.get("kind");
      if (!path) return unknown;
      return { kind: "fs", path, ...(kind === "dir" || kind === "file" ? { fsKind: kind } : {}), ...parseLineFragment(url.hash) };
    }
    case "tasks":
      return isConversationId(id) ? { kind: "task", id } : unknown;
    case "assistants":
      return isConversationId(id) && isLongTermId(id) ? { kind: "assistant", id } : unknown;
    case "new": {
      const text = seenText(url.searchParams.get("prompt") ?? "");
      const prompt = safeSlice(text, 0, LINK_PROMPT_MAX);
      const project = seenText(url.searchParams.get("project") ?? "");
      return { kind: "new", prompt, ...(prompt.length < text.length ? { cut: true } : {}), ...(project ? { project } : {}) };
    }
    case "pending":
      return {
        kind: "pending",
        targetKind: url.searchParams.get("kind") === "img" ? "img" : "link",
        name: url.searchParams.get("name") ?? "",
      };
    default:
      return unknown;
  }
}

function humanizeLine(line: string, files: Readonly<Record<string, FileObject>> | undefined): string {
  return line.replace(CODE_SPAN_OR_URI_RE, (whole, ticks: string | undefined, words: string | undefined, offset: number) => {
    if (ticks) return whole;
    if (words !== undefined) return words.replace(/\\([!-/:-@[-`{-~])/g, "$1");
    const uri = parseGookoUri(whole);
    const file = uri?.kind === "file" ? files?.[uri.id] : undefined;
    const named = uri?.kind === "fs" ? uri.path : file?.sourcePath || file?.name;
    if (!named) return whole;
    const target = `${named}${/#.*/.exec(whole)?.[0] ?? ""}`;
    // In a Markdown `](...)` destination, a path with spaces or parentheses goes in `<...>` so the link stays one.
    return line.startsWith("](", offset - 2) && /[\s()]/.test(target) ? `<${target}>` : target;
  });
}

/**
 * A text with its `gooko://` links as readable paths and names, a task's as its name alone, for where a link does not
 * open: the clipboard, a notification, a line of plain text. Code stays as written.
 */
export function humanizeGookoUris(markdown: string, files?: Readonly<Record<string, FileObject>>): string {
  if (!/gooko:\/\//i.test(markdown)) return markdown;
  const inFence = fenceReader();
  return markdown
    .split("\n")
    .map((line) => (inFence(line) ? line : humanizeLine(line, files)))
    .join("\n");
}
