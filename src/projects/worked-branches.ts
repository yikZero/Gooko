// Which branches work was done on in a worktree, from what git keeps of it (the worktree's own HEAD reflog): no request,
// no reading of command output. A branch only looked at, one of someone else's checked out to review, is not among them.
import { git } from "./common.ts";

export interface WorkedBranches {
  /** Committed on there, or started there from a commit made there. */
  readonly branches: ReadonlySet<string>;
  /** The branch it is on; none on a detached HEAD. */
  readonly current?: string;
  /** Whether git moved it off `first`: the same worktree, on another branch now. */
  readonly left: boolean;
}

/** What moves HEAD to a commit made here (`commit`, `commit (amend)`, `rebase (pick)`, `cherry-pick`…), not to one fetched. */
const MADE = /^(?:commit|cherry-pick|revert|am|merge|rebase)\b(?!.*Fast-forward$)/;
const COMMIT = /^[0-9a-f]{40,64}$/;
const MOVED = /^checkout: moving from (\S+) to (\S+)$/;
const RENAMED = /^Branch: renamed refs\/heads\/(\S+) to refs\/heads\/(\S+)$/;

/** From the oldest entry to the newest, each `<commit> <what happened>`; `first`: the branch the worktree was made on. */
export function branchesOf(reflog: readonly string[], first: string): { readonly branches: Set<string>; readonly left: boolean } {
  let on = first;
  let left = false;
  const branches = new Set<string>();
  const made = new Set<string>();
  for (const line of reflog) {
    const commit = line.slice(0, line.indexOf(" "));
    const what = line.slice(commit.length + 1);
    const moved = MOVED.exec(what);
    const renamed = RENAMED.exec(what);
    if (moved) {
      if (moved[1] === first) left = true;
      on = moved[2]!;
      if (made.has(commit)) branches.add(on);
    } else if (renamed) {
      if (branches.delete(renamed[1]!)) branches.add(renamed[2]!);
      if (renamed[1] === first) left = true;
      if (on === renamed[1]) on = renamed[2]!;
    } else if (MADE.test(what)) {
      made.add(commit);
      branches.add(on);
    }
  }
  // Commits made on a detached HEAD are on no branch.
  for (const branch of branches) if (COMMIT.test(branch)) branches.delete(branch);
  return { branches, left };
}

/**
 * `made`: the branch the worktree was made on, read from its reflog when nobody wrote it down; `base`: what it started
 * from, which is nobody's own work. Throws when git cannot tell.
 */
export async function workedBranches(cwd: string, made: string | undefined, base?: string): Promise<WorkedBranches> {
  const [reflog, current] = await Promise.all([git(cwd, ["reflog", "show", "--format=%H %gs", "HEAD"]), git(cwd, ["branch", "--show-current"])]);
  const entries = reflog.split("\n").filter(Boolean).reverse();
  const movedFrom = entries.flatMap((line) => MOVED.exec(line.slice(line.indexOf(" ") + 1))?.[1] ?? [])[0];
  const first = made ?? movedFrom ?? current;
  const { branches, left } = branchesOf(entries, first);
  for (const shared of ["main", "master", base?.replace(/^(?:refs\/remotes\/)?[^/]+\//, ""), base]) if (shared && shared !== first) branches.delete(shared);
  return { branches, left, ...(current ? { current } : {}) };
}
