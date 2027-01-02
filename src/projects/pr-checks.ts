// Where the checks of open pull requests stand, and whether that is a result yet: a small query for many of them at once
// (src/projects/pr-snapshot.ts reads everything about one), and the rule for which checks have to finish. Which those
// are is GitHub's to say, from three places: the branch's protection, the rules as they hold for this account, and each
// check's own mark. The last alone will not do, as a check that starts after the others is not there to carry it.
import { run } from "./common.ts";
import { type PrCheckRun, parsePrUrl } from "./pr-snapshot.ts";
import { checkStatus, latestChecks } from "./pr-watch.ts";

export interface PrCheck extends PrCheckRun {
  /** Its name alone, as a branch's rules give it (`name` begins with its workflow). */
  readonly job: string;
  /** GitHub marks it as one this pull request needs. */
  readonly required: boolean;
}

export interface PrChecksRead {
  readonly url: string;
  readonly number: number;
  /** OPEN, MERGED or CLOSED. */
  readonly state: string;
  readonly draft: boolean;
  readonly head: string;
  /** MERGEABLE, CONFLICTING or UNKNOWN. */
  readonly mergeable: string;
  /** When it was merged or closed. */
  readonly endedAt?: number;
  /** The checks its base branch asks for, by name, there yet or not. */
  readonly needs: readonly string[];
  readonly checks: readonly PrCheck[];
}

/** `none`: no checks run on it. `conflict`: GitHub starts none until the conflict is gone. */
export type Verdict = "pending" | "pass" | "fail" | "conflict" | "none";

export interface ChecksVerdict {
  readonly verdict: Verdict;
  readonly failed: readonly { readonly name: string; readonly url?: string }[];
  /** Those it still waits for. */
  readonly pending: readonly string[];
  /** Whether its repository says which checks it needs: the ones below do not count then. */
  readonly required: boolean;
  readonly optionalFailed: readonly string[];
  readonly optionalPending: readonly string[];
}

/** Whether a check written with its workflow, or without, is the one of this name. */
export const isCheck = (written: string, job: string): boolean => written === job || written.endsWith(` / ${job}`);

/** One check that failed is a result at once; otherwise all that count have to be over. */
export function judgeChecks(pr: Pick<PrChecksRead, "mergeable" | "needs" | "checks">, ignored: readonly string[]): ChecksVerdict {
  const checks = latestChecks(pr, ignored);
  const needs = new Set(
    [...pr.needs, ...checks.flatMap((check) => (check.required ? [check.job] : []))].filter((name) => !ignored.some((one) => isCheck(one, name))),
  );
  const required = needs.size > 0;
  const counted = required ? checks.filter((check) => needs.has(check.job)) : checks;
  const others = required ? checks.filter((check) => !needs.has(check.job)) : [];
  const named = (from: readonly PrCheck[], status: ReturnType<typeof checkStatus>) => from.filter((check) => checkStatus(check.result) === status);
  const failed = named(counted, "fail").map(({ job, url }) => ({ name: job, ...(url ? { url } : {}) }));
  const missing = [...needs].filter((name) => !counted.some((check) => check.job === name));
  const pending = [...named(counted, "pending").map((check) => check.job), ...missing];
  const verdict: Verdict = pr.mergeable === "CONFLICTING" ? "conflict" : failed.length ? "fail" : pending.length ? "pending" : counted.length ? "pass" : "none";
  const names = (status: "fail" | "pending") => named(others, status).map((check) => check.job);
  return { verdict, failed, pending, required, optionalFailed: names("fail"), optionalPending: names("pending") };
}

interface RawContext {
  name?: string;
  context?: string;
  conclusion?: string | null;
  status?: string;
  state?: string;
  detailsUrl?: string | null;
  targetUrl?: string | null;
  startedAt?: string | null;
  createdAt?: string;
  isRequired?: boolean;
  checkSuite?: { workflowRun?: { workflow?: { name?: string } } | null } | null;
}

interface RawPr {
  number: number;
  url: string;
  state: string;
  isDraft: boolean;
  headRefOid: string;
  mergeable: string;
  mergedAt?: string | null;
  closedAt?: string | null;
  baseRef?: {
    refUpdateRule?: { requiredStatusCheckContexts?: (string | null)[] | null } | null;
    branchProtectionRule?: { requiredStatusCheckContexts?: (string | null)[] | null } | null;
  } | null;
  commits: { nodes: { commit: { statusCheckRollup: { contexts: { nodes: RawContext[] } } | null } }[] };
}

const fields = (number: string) => `
  number url state isDraft headRefOid mergeable mergedAt closedAt
  baseRef{refUpdateRule{requiredStatusCheckContexts} branchProtectionRule{requiredStatusCheckContexts}}
  commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100){nodes{
    ... on CheckRun{name conclusion status detailsUrl startedAt isRequired(pullRequestNumber:${number}) checkSuite{workflowRun{workflow{name}}}}
    ... on StatusContext{context state targetUrl createdAt isRequired(pullRequestNumber:${number})}}}}}}}`;

function readOf(pr: RawPr): PrChecksRead {
  const endedAt = Date.parse(pr.mergedAt ?? pr.closedAt ?? "");
  const { refUpdateRule, branchProtectionRule } = pr.baseRef ?? {};
  const needs = [refUpdateRule, branchProtectionRule].flatMap((rule) => rule?.requiredStatusCheckContexts ?? []);
  return {
    url: pr.url,
    number: pr.number,
    state: pr.state,
    draft: pr.isDraft,
    head: pr.headRefOid,
    mergeable: pr.mergeable,
    ...(endedAt ? { endedAt } : {}),
    needs: [...new Set(needs.filter((name) => typeof name === "string"))],
    checks: (pr.commits.nodes[0]?.commit.statusCheckRollup?.contexts.nodes ?? []).map((node) => {
      const result = node.conclusion ?? (node.status && node.status !== "COMPLETED" ? "PENDING" : (node.state ?? "PENDING"));
      const job = node.name ?? node.context ?? "check";
      return {
        name: [node.checkSuite?.workflowRun?.workflow?.name, job].filter(Boolean).join(" / "),
        job,
        result,
        url: node.detailsUrl ?? node.targetUrl ?? "",
        // One run again and still queued has no start yet: it is the newest all the same.
        at: Date.parse(node.startedAt ?? node.createdAt ?? "") || (result === "PENDING" ? Number.MAX_SAFE_INTEGER : 0),
        required: node.isRequired === true,
      };
    }),
  };
}

/** As many in one query as GitHub answers well within its time. */
const AT_ONCE = 30;

/** Those of `urls` GitHub answered for, by the address asked with. */
export async function fetchPrChecks(urls: readonly string[], env?: NodeJS.ProcessEnv): Promise<Map<string, PrChecksRead>> {
  const read = new Map<string, PrChecksRead>();
  const asked = [...new Set(urls)].flatMap((url) => {
    const at = parsePrUrl(url);
    return at ? [{ url, ...at }] : [];
  });
  for (let from = 0; from < asked.length; from += AT_ONCE) {
    const some = asked.slice(from, from + AT_ONCE);
    const args = ["api", "graphql"];
    const parts = some.map((one, i) => {
      args.push("-f", `o${i}=${one.owner}`, "-f", `r${i}=${one.name}`, "-F", `n${i}=${one.number}`);
      return `p${i}:repository(owner:$o${i},name:$r${i}){pullRequest(number:$n${i}){${fields(`$n${i}`)}}}`;
    });
    args.push("-f", `query=query(${some.map((_, i) => `$o${i}:String!,$r${i}:String!,$n${i}:Int!`).join(",")}){${parts.join(" ")}}`);
    // One that is gone, or a part this account may not read, fails the command with the others answered.
    const stdout = await run("gh", args, { env, timeout: 30_000, maxBuffer: 20 << 20 }).then(
      (out) => out.stdout,
      (error: { stdout?: unknown }) => (typeof error?.stdout === "string" ? error.stdout : ""),
    );
    let data: Record<string, { pullRequest?: RawPr | null } | null> | undefined;
    try {
      data = (JSON.parse(stdout) as { data?: typeof data }).data;
    } catch {
      continue;
    }
    for (const [i, { url }] of some.entries()) {
      const pr = data?.[`p${i}`]?.pullRequest;
      if (pr) read.set(url, readOf(pr));
    }
  }
  return read;
}
