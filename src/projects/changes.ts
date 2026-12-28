// What differs between a project before a save and after it: the one comparison behind what the agent is told, the
// commit in the projects folder (`summarizeProjectChanges`) and the person's card (`projectChanges`,
// src/receipt-changes.ts). A field compared here is in all of them. Of environment variables it has only the names.
import { basename } from "node:path";
import type { ProjectDetail, ProjectScriptDetail } from "../protocol.ts";
import { scriptLines } from "./config.ts";

export type ProjectDifference = {
  /** The source folder it is about: its name, or its path when another has the same name. */
  readonly folder?: string;
} & (
  | {
      readonly kind: "value";
      readonly field: "title" | "branchPrefix" | "warmPool" | "worktree" | "base";
      readonly before?: string | boolean;
      readonly after?: string | boolean;
    }
  | { readonly kind: "list"; readonly field: "folders" | "copyFiles"; readonly before: readonly string[]; readonly after: readonly string[] }
  /** The texts are the same when only the file it is kept in is another. */
  | { readonly kind: "script"; readonly field: "setupScript" | "archiveScript" | "startScript"; readonly before: string; readonly after: string }
  | { readonly kind: "text"; readonly field: "instructions"; readonly before: string; readonly after: string }
  | { readonly kind: "env"; readonly field: "env"; readonly before: readonly string[]; readonly after: readonly string[]; readonly updated: readonly string[] }
);

/**
 * `before` undefined: a new project, of which only what is not as usual is in it, as of a folder that came to one; its
 * name is not (what is said of a new project names it). `basesGiven`: the folders whose base branch was asked for, not
 * found out as usual.
 */
export function projectDifferences(before: ProjectDetail | undefined, after: ProjectDetail, basesGiven: ReadonlySet<string> = new Set()): ProjectDifference[] {
  const found: ProjectDifference[] = [];
  const add = (difference: ProjectDifference, same = String(difference.before ?? "") === String(difference.after ?? "")) => {
    if (!same) found.push(difference);
  };
  type Value = string | boolean | undefined;
  /** `was` undefined: there was none, and `now` is compared with what is usual. */
  const value = (field: Extract<ProjectDifference, { kind: "value" }>["field"], was: Value, now: Value, usual: Value, folder?: string) =>
    add({ kind: "value", field, before: was, after: now, folder }, String(was ?? usual ?? "") === String(now ?? ""));
  const list = (field: "folders" | "copyFiles", was: readonly string[], now: readonly string[], folder?: string) =>
    add({ kind: "list", field, before: was, after: now, folder }, JSON.stringify(was) === JSON.stringify(now));
  const script = (field: "setupScript" | "archiveScript" | "startScript", was: ProjectScriptDetail | undefined, now: ProjectScriptDetail, folder?: string) =>
    add(
      { kind: "script", field, before: was?.content ?? "", after: now.content, folder },
      (was?.content ?? "") === now.content && (was?.path ?? "") === (now.path ?? ""),
    );

  if (before) add({ kind: "value", field: "title", before: before.title, after: after.title });
  list(
    "folders",
    before?.folders.map((folder) => folder.path) ?? [],
    after.folders.map((folder) => folder.path),
  );
  value("branchPrefix", before?.branchPrefix, after.branchPrefix, "");
  value("warmPool", before?.warmPool, after.warmPool, false);
  for (const now of after.folders) {
    const was = before?.folders.find((other) => other.path === now.path);
    const folder = after.folders.filter((other) => other.name === now.name).length > 1 ? now.path : now.name;
    // The project's own choice is its main folder's, and stands for the others also while that one is no Git repository.
    const main = now === after.folders[0];
    if (!main || now.git) value("worktree", was?.defaultWorktree, now.defaultWorktree, main, folder);
    else if (after.hasGit) value("worktree", before?.hasGit ? before.worktree : undefined, after.worktree, true, folder);
    value("base", was?.base, now.base, was || basesGiven.has(now.path) ? undefined : now.base, folder);
    list("copyFiles", was?.copyFiles ?? [], now.copyFiles, folder);
    script("setupScript", was?.scripts.setup, now.scripts.setup, folder);
    script("archiveScript", was?.scripts.archive, now.scripts.archive, folder);
  }
  script("startScript", before?.scripts.start, after.scripts.start);
  const had = before?.env ?? {};
  const names = [had, after.env].map((env) => Object.keys(env).sort()) as [string[], string[]];
  const updated = names[1].filter((name) => name in had && had[name] !== after.env[name]);
  add({ kind: "env", field: "env", before: names[0], after: names[1], updated }, !updated.length && JSON.stringify(names[0]) === JSON.stringify(names[1]));
  add({ kind: "text", field: "instructions", before: before?.instructions ?? "", after: after.instructions ?? "" });
  return found;
}

const UNSET: Partial<Record<ProjectDifference["field"], string>> = { branchPrefix: "(inherit)" };

function note(difference: ProjectDifference): string {
  const { kind, field, before, after, folder } = difference;
  const what = folder ? `${field} [${folder}]` : field;
  switch (kind) {
    case "value":
      return `${what}: ${[before, after].map((value) => (value === undefined || value === "" ? (UNSET[field] ?? "(none)") : value)).join(" -> ")}`;
    case "list":
      return `${what}: ${before.length} -> ${after.length}${field === "folders" ? ` (primary: ${basename(after[0] ?? "")})` : " patterns"}`;
    case "script":
      return after ? `${what} (${scriptLines(after)} lines)` : `${what} removed`;
    case "text":
      return after ? `${what} (${after.length} chars)` : `${what} cleared`;
    case "env": {
      const added = after.filter((name) => !before.includes(name));
      const removed = before.filter((name) => !after.includes(name));
      const parts = [
        added.length ? `+${added.join(",")}` : "",
        difference.updated.length ? `~${difference.updated.join(",")}` : "",
        removed.length ? `-${removed.join(",")}` : "",
      ];
      return `${what}: ${parts.filter(Boolean).join(" ")}`;
    }
  }
}

/** The differences in short, for the agent that saved the project: the fields, and a line about them. */
export function summarizeProjectChanges(differences: readonly ProjectDifference[]): { changed: string[]; summary: string } {
  return {
    changed: [...new Set(differences.map(({ field }) => field))],
    summary: differences.map(note).join("; ") || "no changes",
  };
}
