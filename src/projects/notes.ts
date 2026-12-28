// Project-scoped durable notes (`~/.gooko/projects/<id>/memory/notes.md`): one dated line each, secret-filtered and deduplicated.

import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "../atomic-write.ts";
import { clientError } from "../client-errors.ts";
import type { GookoHome } from "../home.ts";
import type { ProjectNotesInfo } from "../protocol.ts";
import { noteBlocks, noteKey, noteLines, SECRET_LIKE } from "../shared/memory-notes.ts";
import { projectsRoot, VALID_PROJECT_ID } from "./common.ts";

export const PROJECT_NOTES_TITLE = "# Project notes";
export const MAX_PROJECT_NOTE_CHARS = 300;

export function projectNotesPath(home: Pick<GookoHome, "root">, projectId: string): string {
  return join(projectsRoot(home), projectId, "memory", "notes.md");
}

function stripBulletAndDate(line: string): string {
  return line
    .trim()
    .replace(/^-\s+/, "")
    .replace(/^\d{4}-\d{2}-\d{2}\s+/, "")
    .trim();
}

export function projectNotesMeta(home: Pick<GookoHome, "root">, projectId: string): ProjectNotesInfo {
  if (!VALID_PROJECT_ID.test(projectId)) throw clientError(`Project not found: ${projectId}`, `找不到这个项目：${projectId}`, "not_found");
  const path = projectNotesPath(home, projectId);
  if (!existsSync(path)) return { path, count: 0 };
  try {
    const stat = statSync(path);
    const content = readFileSync(path, "utf8");
    return { path, count: noteLines(content).length, updatedAt: stat.mtimeMs };
  } catch {
    return { path, count: 0 };
  }
}

export interface ProjectNoteResult {
  readonly added: boolean;
  /** Another note says the same already. */
  readonly duplicate: boolean;
  readonly path: string;
  readonly count: number;
  /** The note as it stands in the file now; for a duplicate, only when it took the place of another. */
  readonly line?: string;
  /** The note it took the place of, as it stood. */
  readonly replaced?: string;
}

/** One fact is one note, whatever the date and spacing. */
const factKey = (note: string): string => noteKey(stripBulletAndDate(note));

/**
 * Adds one dated line to `notes.md`, or puts it in the place of the note `replaces`. That note is named by what it says:
 * one changed or replaced meanwhile, by another session, is refused and not overwritten. Nothing is awaited from the
 * read to the write, so two calls lose neither's note.
 */
export function saveProjectNote(home: Pick<GookoHome, "root">, projectId: string, rawNote: string, replaces?: string): ProjectNoteResult {
  if (!VALID_PROJECT_ID.test(projectId)) {
    throw clientError(`Project not found: ${projectId}`, `找不到这个项目：${projectId}`, "not_found");
  }
  if (typeof rawNote !== "string") {
    throw clientError("Project note must be a string", "项目笔记必须是文本");
  }
  const trimmed = rawNote.trim();
  if (!trimmed) {
    throw clientError("Project note cannot be empty", "项目笔记不能为空");
  }
  if (/[\r\n]/.test(trimmed)) {
    throw clientError("Project note must be a single line", "项目笔记必须是单行");
  }
  if (trimmed.length > MAX_PROJECT_NOTE_CHARS) {
    throw clientError(
      `Project note is ${trimmed.length} characters long; it can be at most ${MAX_PROJECT_NOTE_CHARS}`,
      `项目笔记现在有 ${trimmed.length} 字，最多 ${MAX_PROJECT_NOTE_CHARS} 字`,
    );
  }
  if (SECRET_LIKE.some((pattern) => pattern.test(trimmed))) {
    throw clientError("Project notes cannot contain secrets or tokens", "项目笔记不能包含密钥或凭证");
  }
  const fact = stripBulletAndDate(trimmed);
  if (!fact) {
    throw clientError("Project note cannot be empty", "项目笔记不能为空");
  }
  const entry = `- ${new Date().toLocaleDateString("en-CA")} ${fact}`;
  const path = projectNotesPath(home, projectId);
  const existing = existsSync(path) ? readFileSync(path, "utf8") : "";
  const lines = existing.split("\n");
  const notes = noteBlocks(lines);
  const replacedKey = replaces === undefined ? undefined : factKey(replaces);
  const replaced = notes.filter((note) => factKey(note.text) === replacedKey);
  if (replaces !== undefined && replaced.length === 0) {
    throw clientError(
      `No project note says that (any more), so nothing was saved. Read ${path} again and give the whole note as it stands there`,
      `没有这条项目笔记，或它已经变了，所以什么都没有保存。请重新读 ${path}，写出那条笔记现在的全文`,
      "not_found",
    );
  }
  const others = notes.filter((note) => !replaced.includes(note));
  const same = others.find((note) => factKey(note.text) === factKey(fact));
  if (same && replaced.length === 0) return { added: false, duplicate: true, path, count: notes.length };
  if (replaced.length > 0) {
    const gone = new Set(replaced.flatMap((note) => note.lines));
    const place = replaced[0]!.lines[0]!;
    const left = lines.flatMap((line, index) => (index === place && !same ? [entry] : gone.has(index) ? [] : [line]));
    writeFileAtomic(path, left.join("\n"));
  } else {
    const before = existing.trim() ? existing.replace(/\n?$/, "\n") : `${PROJECT_NOTES_TITLE}\n\n`;
    writeFileAtomic(path, `${before}${entry}\n`);
  }
  return {
    added: !same,
    duplicate: same !== undefined,
    path,
    count: others.length + (same ? 0 : 1),
    line: same?.text ?? entry,
    ...(replaced[0] ? { replaced: replaced[0].text } : {}),
  };
}
