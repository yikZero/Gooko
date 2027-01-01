// Fork-aware GitHub PR lookup, CI check normalization, and PR merge helpers via `gh`.
import { readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { clientError } from "../client-errors.ts";
import type { PrCheckItem, PrInfo } from "../protocol.ts";
import { prAddress } from "../shared/pr-address.ts";
import { git, run, validateGitRef } from "./common.ts";

/** Parses `owner/repo` from SSH or HTTPS GitHub remote URLs (returns undefined for non-GitHub URLs). */
export function parseGitHubSlug(remoteUrl: string): { owner: string; repo: string; slug: string } | undefined {
  const trimmed = remoteUrl.trim();
  const match =
    /^(?:https?:\/\/(?:[^/\s@]+@)?|ssh:\/\/git@)github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(trimmed) ??
    /^git@github\.com:([^/\s]+)\/([^/\s]+?)(?:\.git)?$/i.exec(trimmed);
  if (!match) return undefined;
  const owner = match[1]!;
  const repo = match[2]!;
  return { owner, repo, slug: `${owner}/${repo}` };
}

export interface RawGhPr {
  number?: number;
  url?: string;
  title?: string;
  state?: string;
  isDraft?: boolean;
  baseRefName?: string;
  headRefName?: string;
  headRepositoryOwner?: { login?: string };
  mergeable?: string;
  mergeStateStatus?: string;
  reviewDecision?: string;
  comments?: unknown[];
  author?: { login?: string };
  headRefOid?: string;
  additions?: number;
  deletions?: number;
  createdAt?: string;
  mergedAt?: string | null;
  closedAt?: string | null;
  statusCheckRollup?: {
    __typename?: string;
    name?: string;
    workflowName?: string;
    context?: string;
    status?: string;
    conclusion?: string;
    state?: string;
    detailsUrl?: string;
    targetUrl?: string;
    startedAt?: string;
    completedAt?: string;
    createdAt?: string;
  }[];
}

type RawRollupItem = NonNullable<RawGhPr["statusCheckRollup"]>[number];

function parseRollupTime(raw: string | undefined): number {
  if (!raw) return -1;
  const ms = Date.parse(raw);
  // Treat Go/GraphQL zero-times (`0001-01-01T00:00:00Z`) and invalid dates as unset.
  return Number.isFinite(ms) && ms > 0 ? ms : -1;
}

/** Primary ordering score for deduplicating repeated runs of the same check. */
function rollupRank(item: RawRollupItem, isStatusContext: boolean): { primary: number; secondary: number } {
  if (isStatusContext) {
    const t = Math.max(parseRollupTime(item.createdAt), parseRollupTime(item.startedAt), parseRollupTime(item.completedAt));
    return { primary: t, secondary: t };
  }
  const started = parseRollupTime(item.startedAt);
  const created = parseRollupTime(item.createdAt);
  const completed = parseRollupTime(item.completedAt);
  const st = (item.status ?? "").toUpperCase();
  const isActive = Boolean(st && st !== "COMPLETED");
  // Active queued/in-progress re-runs without a valid startedAt yet always supersede older completed runs.
  const primary = started > 0 ? started : isActive ? Number.POSITIVE_INFINITY : created > 0 ? created : completed;
  const secondary = completed > 0 ? completed : started > 0 ? started : created;
  return { primary, secondary };
}

/** Keeps only the latest run per check so superseded failed CheckRuns do not poison PR CI status. */
function deduplicateRollup(rollup: readonly RawRollupItem[]): RawRollupItem[] {
  const latestByKey = new Map<string, { item: RawRollupItem; primary: number; secondary: number }>();
  for (const item of rollup) {
    const isStatusContext = item.__typename === "StatusContext" || (!item.status && Boolean(item.state));
    const name = item.name || item.context || "check";
    const key = isStatusContext ? `sc\0${name}` : `cr\0${item.workflowName ?? ""}\0${name}`;
    const { primary, secondary } = rollupRank(item, isStatusContext);
    const prev = latestByKey.get(key);
    if (!prev || primary > prev.primary || (primary === prev.primary && secondary >= prev.secondary)) {
      latestByKey.set(key, { item, primary, secondary });
    }
  }
  return [...latestByKey.values()].map((entry) => entry.item);
}

/** Normalizes raw `gh pr list/view --json` output into `PrInfo` with aggregated CI check health. */
export function normalizePrData(raw: RawGhPr): PrInfo | undefined {
  if (typeof raw.number !== "number" || typeof raw.url !== "string") return undefined;
  const rollup = Array.isArray(raw.statusCheckRollup) ? deduplicateRollup(raw.statusCheckRollup) : [];
  let passed = 0;
  let failed = 0;
  let pending = 0;
  const items: PrCheckItem[] = [];
  for (const c of rollup) {
    const name = c.name || c.context || "check";
    const url = c.detailsUrl || c.targetUrl;
    let status: PrCheckItem["status"] = "pending";
    if (c.__typename === "StatusContext" || (!c.status && c.state)) {
      const s = (c.state ?? "").toUpperCase();
      if (s === "SUCCESS") status = "pass";
      else if (s === "FAILURE" || s === "ERROR") status = "fail";
      else status = "pending";
    } else {
      const st = (c.status ?? "").toUpperCase();
      const concl = (c.conclusion ?? "").toUpperCase();
      if (st && st !== "COMPLETED") {
        status = "pending";
      } else if (concl === "SUCCESS" || concl === "NEUTRAL" || concl === "SKIPPED") {
        status = "pass";
      } else if (concl) {
        status = "fail";
      } else {
        status = "pending";
      }
    }
    if (status === "pass") passed += 1;
    else if (status === "fail") failed += 1;
    else pending += 1;
    items.push({ name, status, ...(url ? { url } : {}) });
  }
  const mergeable = raw.mergeable === "MERGEABLE" || raw.mergeable === "CONFLICTING" || raw.mergeable === "UNKNOWN" ? raw.mergeable : undefined;
  const reviewDecision =
    raw.reviewDecision === "APPROVED" || raw.reviewDecision === "CHANGES_REQUESTED" || raw.reviewDecision === "REVIEW_REQUIRED" || raw.reviewDecision === ""
      ? raw.reviewDecision
      : undefined;
  const createdAt = Date.parse(raw.createdAt ?? "");
  const endedAt = Date.parse(raw.mergedAt ?? raw.closedAt ?? "");
  return {
    number: raw.number,
    url: raw.url,
    title: raw.title,
    state: raw.state ?? "OPEN",
    draft: Boolean(raw.isDraft),
    baseRef: raw.baseRefName,
    headRef: raw.headRefName,
    mergeable,
    mergeStateStatus: raw.mergeStateStatus,
    reviewDecision,
    commentCount: Array.isArray(raw.comments) ? raw.comments.length : undefined,
    // gh writes an App's account as `app/dependabot`, GitHub's pages as `dependabot[bot]`.
    ...(raw.author?.login ? { author: raw.author.login.replace(/^app\/(.+)$/, "$1[bot]") } : {}),
    ...(raw.headRefOid ? { headSha: raw.headRefOid } : {}),
    ...(typeof raw.additions === "number" && typeof raw.deletions === "number" ? { additions: raw.additions, deletions: raw.deletions } : {}),
    ...(createdAt > 0 ? { createdAt } : {}),
    ...(endedAt > 0 ? { endedAt } : {}),
    ...(items.length > 0 ? { checks: { total: items.length, passed, failed, pending, items: items.slice(0, 30) } } : {}),
  };
}

/**
 * Picks the best PR match from `gh pr list --head <branch>` (OPEN > MERGED > CLOSED).
 * When `originOwner` is known, restricts strictly to PRs owned by `originOwner` (never matching another contributor's fork PR).
 */
export function selectMatchingPr(candidates: readonly RawGhPr[], originOwner?: string): RawGhPr | undefined {
  if (candidates.length === 0) return undefined;
  const pool = originOwner ? candidates.filter((p) => p.headRepositoryOwner?.login?.toLowerCase() === originOwner.toLowerCase()) : candidates;
  if (pool.length === 0) return undefined;
  const rank = (state?: string) => (state === "OPEN" ? 0 : state === "MERGED" ? 1 : 2);
  return [...pool].sort((a, b) => rank(a.state) - rank(b.state) || (b.number ?? 0) - (a.number ?? 0))[0];
}

type GitHubCtx = { targetRepo?: string; originOwner?: string; baseRemote?: string };
const ghCtxCache = new Map<string, { readonly mtimeMs: number; readonly ctx: GitHubCtx }>();

/** Off the event loop: the worktree may sit on a volume that is slow to answer, and this runs for every session on a timer. */
async function gitConfigMtime(cwd: string): Promise<number> {
  try {
    const dotGit = join(cwd, ".git");
    const st = await stat(dotGit);
    if (st.isDirectory()) return (await stat(join(dotGit, "config"))).mtimeMs;
    if (st.isFile()) {
      const content = await readFile(dotGit, "utf8");
      const m = /^gitdir:\s*(.+)$/m.exec(content);
      if (m) {
        const gitDir = resolve(cwd, m[1]!.trim());
        const commondir = await readFile(join(gitDir, "commondir"), "utf8").then(
          (text) => text.trim(),
          () => "",
        );
        const cfg = commondir ? resolve(gitDir, commondir, "config") : join(gitDir, "config");
        return (await stat(cfg)).mtimeMs;
      }
    }
  } catch {
    // fallback: uncached
  }
  return -1;
}

export async function resolveGitHubContext(cwd: string, base?: string): Promise<GitHubCtx> {
  const mtimeMs = await gitConfigMtime(cwd);
  const cacheKey = `${cwd}\0${base ?? ""}`;
  if (mtimeMs >= 0) {
    const cached = ghCtxCache.get(cacheKey);
    if (cached && cached.mtimeMs === mtimeMs) return cached.ctx;
  }
  const remotes = (await git(cwd, ["remote"]).catch(() => ""))
    .split("\n")
    .map((r) => r.trim())
    .filter(Boolean);
  const baseRemoteCandidate = base?.includes("/") ? base.split("/")[0] : undefined;
  const baseRemote =
    baseRemoteCandidate && remotes.includes(baseRemoteCandidate)
      ? baseRemoteCandidate
      : remotes.includes("upstream")
        ? "upstream"
        : remotes.includes("origin")
          ? "origin"
          : remotes[0];
  const [targetUrl, originUrl] = await Promise.all([
    baseRemote ? git(cwd, ["remote", "get-url", "--", baseRemote]).catch(() => "") : Promise.resolve(""),
    remotes.includes("origin") ? git(cwd, ["remote", "get-url", "--", "origin"]).catch(() => "") : Promise.resolve(""),
  ]);
  const target = targetUrl ? parseGitHubSlug(targetUrl) : undefined;
  const origin = originUrl ? parseGitHubSlug(originUrl) : undefined;
  const ctx: GitHubCtx = {
    targetRepo: target?.slug,
    originOwner: origin?.owner,
    baseRemote,
  };
  if (mtimeMs >= 0) {
    if (ghCtxCache.size >= 256) ghCtxCache.clear();
    ghCtxCache.set(cacheKey, { mtimeMs, ctx });
  }
  return ctx;
}

export const GH_PR_FIELDS =
  "number,url,title,state,isDraft,baseRefName,headRefName,headRepositoryOwner,mergeable,mergeStateStatus,reviewDecision,statusCheckRollup,comments,author,additions,deletions,headRefOid,createdAt,mergedAt,closedAt";

const PR_INFO_TTL_MS = 15_000;
const prInfoCache = new Map<string, { readonly at: number; readonly value: PrInfo | undefined }>();
const prInfoInFlight = new Map<string, Promise<PrInfo | undefined>>();

/** Fork-aware GitHub PR lookup for `branch` against the target repo derived from `base` / remotes (with single-flight + 15s TTL cache). */
export async function fetchPrInfo(
  cwd: string,
  branch: string,
  base: string | undefined,
  env?: NodeJS.ProcessEnv,
  preResolvedCtx?: GitHubCtx,
  bypassCache = false,
): Promise<PrInfo | undefined> {
  if (!branch || branch === "HEAD") return undefined;
  let safeBranch: string;
  try {
    safeBranch = validateGitRef(branch, "branch");
  } catch {
    return undefined;
  }
  const ctx = preResolvedCtx ?? (await resolveGitHubContext(cwd, base));
  const cacheKey = `${ctx.targetRepo ?? cwd}\0${ctx.originOwner ?? ""}\0${safeBranch}\0${env?.HTTPS_PROXY ?? env?.https_proxy ?? ""}`;
  if (bypassCache) {
    prInfoCache.delete(cacheKey);
  } else {
    const cached = prInfoCache.get(cacheKey);
    if (cached && Date.now() - cached.at < PR_INFO_TTL_MS) return cached.value;
    const pending = prInfoInFlight.get(cacheKey);
    if (pending !== undefined) return pending;
  }

  const task = (async (): Promise<{ value: PrInfo | undefined; cacheable: boolean }> => {
    if (ctx.targetRepo) {
      const out = await run("gh", ["pr", "list", "--repo", ctx.targetRepo, "--head", safeBranch, "--state", "all", "--limit", "30", "--json", GH_PR_FIELDS], {
        cwd,
        timeout: 15_000,
        env,
      }).catch(() => undefined);
      if (out) {
        try {
          const list = JSON.parse(out.stdout) as RawGhPr[];
          if (Array.isArray(list)) {
            const picked = selectMatchingPr(list, ctx.originOwner);
            return { value: picked ? normalizePrData(picked) : undefined, cacheable: true };
          }
        } catch {}
      }
    }
    const fallback = await run("gh", ["pr", "view", safeBranch, "--json", GH_PR_FIELDS], { cwd, timeout: 15_000, env }).catch(() => undefined);
    if (!fallback) return { value: undefined, cacheable: false };
    try {
      const raw = JSON.parse(fallback.stdout) as RawGhPr;
      if (raw.headRefName && raw.headRefName !== safeBranch) return { value: undefined, cacheable: true };
      if (ctx.originOwner && raw.headRepositoryOwner?.login && raw.headRepositoryOwner.login.toLowerCase() !== ctx.originOwner.toLowerCase()) {
        return { value: undefined, cacheable: true };
      }
      return { value: normalizePrData(raw), cacheable: true };
    } catch {
      return { value: undefined, cacheable: false };
    }
  })()
    .then(({ value, cacheable }) => {
      if (cacheable) {
        if (prInfoCache.size >= 256) prInfoCache.clear();
        prInfoCache.set(cacheKey, { at: Date.now(), value });
      }
      return value;
    })
    .finally(() => {
      if (prInfoInFlight.get(cacheKey) === task) prInfoInFlight.delete(cacheKey);
    });
  if (!bypassCache) prInfoInFlight.set(cacheKey, task);
  return task;
}

/** A PR by its address (`gh pr view <url>`): its branch (`headRef`) and state; undefined when `gh` cannot read it. */
export async function fetchPrByUrl(url: string, env?: NodeJS.ProcessEnv): Promise<PrInfo | undefined> {
  if (!/^https:\/\/[^/\s]+\/[^/\s]+\/[^/\s]+\/pull\/\d+/.test(url)) return undefined;
  const out = await run("gh", ["pr", "view", url, "--json", GH_PR_FIELDS], { timeout: 15_000, env }).catch(() => undefined);
  if (!out) return undefined;
  try {
    return normalizePrData(JSON.parse(out.stdout) as RawGhPr);
  } catch {
    return undefined;
  }
}

/** The one to merge: a pull request by its address, or the branch's own in the repository its base is in. */
export type PrToMerge = { readonly url: string } | { readonly branch: string; readonly base?: string };

async function toMerge(cwd: string, target: PrToMerge, env?: NodeJS.ProcessEnv) {
  if ("branch" in target) {
    const branch = validateGitRef(target.branch, "branch");
    const ctx = await resolveGitHubContext(cwd, target.base);
    const read = (fresh = false) => fetchPrInfo(cwd, branch, target.base, env, ctx, fresh);
    return { repo: ctx.targetRepo, branch, read };
  }
  const at = prAddress(target.url);
  return { repo: at && `${at.host.toLowerCase() === "github.com" ? "" : `${at.host}/`}${at.owner}/${at.name}`, read: () => fetchPrByUrl(target.url, env) };
}

/** What GitHub and `gh` refuse a merge with, in words of ours that say what to do; anything else stays as it came. */
function refusalOf(reason: unknown, pr: PrInfo): Error | undefined {
  const said = String((reason as { stderr?: unknown })?.stderr ?? "");
  const base = pr.baseRef ?? "the base branch";
  // The server's words are as written: the spaces around a name of Latin letters are its own.
  const baseZh = pr.baseRef ? ` ${pr.baseRef} ` : "基础分支";
  if (/does not have the correct permissions|must have (push|write|admin)|resource not accessible/i.test(said))
    return clientError("You don’t have permission to merge in this repository", "你没有这个仓库的合并权限", "conflict");
  if (/base branch policy prohibits|repository rule violations/i.test(said))
    return clientError(
      "Repository rules don’t allow merging this PR yet. Check what’s missing on GitHub.",
      "仓库规则暂不允许合并，可以到 GitHub 查看还缺什么",
      "conflict",
    );
  if (/not up to date with the base branch/i.test(said))
    return clientError(`This branch is behind ${base}. Update it, then merge.`, `分支落后于${baseZh.trimEnd()}，请先更新分支再合并`, "conflict");
  if (/merge commit cannot be cleanly created/i.test(said))
    return clientError(`This PR has conflicts with ${base}. Resolve them, then merge.`, `PR 和${baseZh}有冲突，请先解决再合并`, "conflict");
  return undefined;
}

/** Merges a GitHub PR of a session via `gh pr merge`. */
export async function mergeSessionPr(
  cwd: string,
  target: PrToMerge,
  method: "squash" | "merge" | "rebase",
  deleteRemoteBranch: boolean,
  env?: NodeJS.ProcessEnv,
): Promise<{ merged: true; pr?: PrInfo }> {
  const { repo, branch, read } = await toMerge(cwd, target, env);
  const pr = await read();
  if (!pr)
    throw branch
      ? clientError("No pull request for the current branch", "没有找到当前分支对应的 PR", "conflict")
      : clientError("Couldn’t read this PR from GitHub. Try again in a moment.", "没能从 GitHub 读到这个 PR，请稍后再试", "conflict");
  if (pr.state === "MERGED") return { merged: true, pr };
  if (pr.state !== "OPEN") {
    const stateEn = pr.state === "CLOSED" ? "closed" : pr.state.toLowerCase();
    const stateZh = pr.state === "CLOSED" ? "已关闭" : `当前状态为 ${pr.state}`;
    throw clientError(`PR #${pr.number} is ${stateEn} and can’t be merged`, `PR #${pr.number} ${stateZh}，无法合并`, "conflict");
  }
  if (pr.draft)
    throw clientError(
      `PR #${pr.number} is still a draft. Mark it ready for review before merging.`,
      `PR #${pr.number} 仍是草稿，请先标记为「Ready for review」再合并`,
      "conflict",
    );

  const args = ["pr", "merge", String(pr.number), `--${method}`];
  if (repo) {
    args.push("--repo", repo);
    if (deleteRemoteBranch) args.push("--delete-branch");
  }
  await run("gh", args, { cwd, timeout: 60_000, env }).catch((reason: unknown) => {
    throw refusalOf(reason, pr) ?? reason;
  });
  // When `--repo` was omitted, avoid `gh pr merge --delete-branch` mutating the local worktree; delete the remote branch directly.
  if (!repo && branch && deleteRemoteBranch) {
    await run("git", ["-C", cwd, "push", "origin", "--delete", "--", branch], { timeout: 30_000, env }).catch(() => undefined);
  }
  const refreshed = await read(true).catch(() => undefined);
  return { merged: true, pr: refreshed?.state === "MERGED" ? refreshed : { ...pr, ...refreshed, state: "MERGED", endedAt: Date.now() } };
}

/**
 * Whether a local branch may be force-deleted because its PR was merged: only when GitHub says so now and the PR's head
 * is exactly the branch's last commit. A commit made after the merge (or a PR that cannot be checked) keeps the plain
 * delete, which refuses unmerged work.
 */
export function mergedPrCoversBranch(pr: Pick<PrInfo, "state" | "headSha"> | undefined, branchTip: string | undefined): boolean {
  return pr?.state === "MERGED" && Boolean(pr.headSha) && Boolean(branchTip) && pr.headSha === branchTip;
}
