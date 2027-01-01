// The pull requests of several branches, and several by their address, in one GraphQL query through `gh`. Either all of
// it is answered or none: a branch GitHub said nothing of must not read as one without a pull request.
import type { PrInfo } from "../protocol.ts";
import { prAddress } from "../shared/pr-address.ts";
import { run } from "./common.ts";
import { fetchPrByUrl, GH_PR_FIELDS, normalizePrData, type RawGhPr, resolveGitHubContext } from "./github.ts";

export interface PrQuestion {
  /** A folder of the repository, what its branches start from, and the branches asked about. */
  readonly branches: readonly { readonly cwd: string; readonly base?: string; readonly names: readonly string[] }[];
  /** Pull requests by their address. */
  readonly urls: readonly string[];
}

export interface PrAnswer {
  /** The pull requests of the branches asked about, whatever became of them. */
  readonly ofBranches: readonly PrInfo[];
  /** Those asked for by address; one that is not there is left out. */
  readonly named: readonly PrInfo[];
  /** Asked for by address, in a repository this account may not read (or one that is gone): nothing is known of them. */
  readonly unread: readonly string[];
  /** The account `gh` is signed in with. */
  readonly viewer: string;
}

type Asked = { readonly owner: string; readonly name: string } & (
  | { readonly head: string; readonly from?: string }
  | { readonly number: number; readonly url: string }
);

const FIELDS = `
  number url title state isDraft baseRefName headRefName headRepositoryOwner{login} mergeable mergeStateStatus reviewDecision
  comments{totalCount} author{login __typename} additions deletions headRefOid createdAt mergedAt closedAt
  commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100){nodes{__typename
    ... on CheckRun{name conclusion status detailsUrl startedAt completedAt checkSuite{workflowRun{workflow{name}}}}
    ... on StatusContext{context state targetUrl createdAt}}}}}}}`;

type RawCheck = NonNullable<RawGhPr["statusCheckRollup"]>[number] & { checkSuite?: { workflowRun?: { workflow?: { name?: string } } | null } | null };
type RawNode = Omit<RawGhPr, "comments" | "author"> & {
  comments?: { totalCount?: number };
  author?: { login: string; __typename?: string } | null;
  commits?: { nodes: { commit: { statusCheckRollup: { contexts: { nodes: RawCheck[] } } | null } }[] };
};
type RawAnswer = {
  data?: Record<string, { login?: string; viewerPermission?: string | null; pullRequests?: { nodes: RawNode[] }; pullRequest?: RawNode | null } | null> | null;
  errors?: { type?: string; path?: (string | number)[] }[];
};

/** What an account may be in a repository to merge there. */
const MAY_MERGE: ReadonlySet<string> = new Set(["WRITE", "MAINTAIN", "ADMIN"]);

function prOf({ comments, author, commits, ...raw }: RawNode, permission: string | null | undefined): PrInfo | undefined {
  const checks = commits?.nodes[0]?.commit.statusCheckRollup?.contexts.nodes;
  const info = normalizePrData({
    ...raw,
    ...(author ? { author: { login: author.__typename === "Bot" ? `${author.login}[bot]` : author.login } } : {}),
    ...(checks ? { statusCheckRollup: checks.map(({ checkSuite, ...check }) => ({ ...check, workflowName: checkSuite?.workflowRun?.workflow?.name })) } : {}),
  });
  return (
    info && {
      ...info,
      ...(typeof comments?.totalCount === "number" ? { commentCount: comments.totalCount } : {}),
      ...(permission ? { viewerCanMerge: MAY_MERGE.has(permission) } : {}),
    }
  );
}

/** As many in one query as GitHub answers well within its time. */
const AT_ONCE = 20;

async function ask(asked: readonly Asked[], env: NodeJS.ProcessEnv | undefined): Promise<PrAnswer | undefined> {
  const args = ["api", "graphql"];
  const variables: string[] = [];
  const parts = asked.map((one, i) => {
    variables.push(`$owner${i}:String!`, `$name${i}:String!`);
    args.push("-f", `owner${i}=${one.owner}`, "-f", `name${i}=${one.name}`);
    const repository = (inner: string) => `a${i}:repository(owner:$owner${i},name:$name${i}){viewerPermission ${inner}}`;
    if ("number" in one) {
      variables.push(`$number${i}:Int!`);
      args.push("-F", `number${i}=${one.number}`);
      return repository(`pullRequest(number:$number${i}){...Pr}`);
    }
    variables.push(`$head${i}:String!`);
    args.push("-f", `head${i}=${one.head}`);
    return repository(`pullRequests(headRefName:$head${i},first:10,orderBy:{field:CREATED_AT,direction:DESC}){nodes{...Pr}}`);
  });
  args.push("-f", `query=query(${variables.join(",")}){viewer{login} ${parts.join(" ")}} fragment Pr on PullRequest{${FIELDS}}`);
  // A part GitHub has nothing for (a pull request or repository that is gone) fails the command, with the others answered.
  const stdout = await run("gh", args, { env, timeout: 30_000, maxBuffer: 20 << 20 }).then(
    (out) => out.stdout,
    (error: { stdout?: unknown }) => (typeof error?.stdout === "string" ? error.stdout : ""),
  );
  let answer: RawAnswer;
  try {
    answer = JSON.parse(stdout) as RawAnswer;
  } catch {
    return undefined;
  }
  const viewer = answer.data?.viewer?.login;
  if (!viewer) return undefined;
  const said = (type: string) => (answer.errors ?? []).filter((error) => error.type === type);
  // The repository is there and the pull request is not; or this account is told nothing of the repository.
  const gone = new Set(said("NOT_FOUND").flatMap(({ path }) => (path?.length === 2 ? [path[0]] : [])));
  const refused = new Set([
    ...said("NOT_FOUND").flatMap(({ path }) => (path?.length === 1 ? [path[0]] : [])),
    // A token may read a repository and not its pull requests.
    ...said("FORBIDDEN").flatMap(({ path }) => (path ? [path[0]] : [])),
  ]);
  const ofBranches: PrInfo[] = [];
  const named: PrInfo[] = [];
  const unread: string[] = [];
  for (const [i, one] of asked.entries()) {
    const part = answer.data?.[`a${i}`];
    if ("number" in one) {
      const pr = part?.pullRequest ? prOf(part.pullRequest, part.viewerPermission) : undefined;
      if (pr) named.push(pr);
      else if (refused.has(`a${i}`)) unread.push(one.url);
      else if (!gone.has(`a${i}`)) return undefined;
      continue;
    }
    if (!part?.pullRequests) return undefined;
    for (const node of part.pullRequests.nodes) {
      // A fork's branch of the same name is someone else's.
      if (one.from && node.headRepositoryOwner?.login?.toLowerCase() !== one.from.toLowerCase()) continue;
      const pr = prOf(node, part.viewerPermission);
      if (pr) ofBranches.push(pr);
    }
  }
  return { ofBranches, named, unread, viewer };
}

/** A branch of a repository that is not on github.com by its remote's address (GitHub Enterprise, an SSH alias): asked one by one. */
async function askAlone(cwd: string, branch: string, env: NodeJS.ProcessEnv | undefined): Promise<readonly PrInfo[] | undefined> {
  try {
    const { stdout } = await run("gh", ["pr", "view", branch, "--json", GH_PR_FIELDS], { cwd, timeout: 15_000, env });
    const raw = JSON.parse(stdout) as RawGhPr;
    const pr = raw.headRefName === branch ? normalizePrData(raw) : undefined;
    return pr ? [pr] : [];
  } catch (error) {
    return /no pull requests found/i.test(String((error as { stderr?: unknown })?.stderr ?? "")) ? [] : undefined;
  }
}

/** Undefined when anything asked got no answer: no `gh`, not signed in, no network, a branch's repository it may not read. */
export async function lookUpPrs(question: PrQuestion, env?: NodeJS.ProcessEnv): Promise<PrAnswer | undefined> {
  const asked = new Map<string, Asked>();
  const alone: PrInfo[] = [];
  const elsewhere = new Set<string>();
  for (const { cwd, base, names } of question.branches) {
    if (!names.length) continue;
    const { targetRepo, originOwner, baseRemote } = await resolveGitHubContext(cwd, base);
    // A repository without a remote has no pull requests.
    if (!baseRemote) continue;
    const [owner, name] = targetRepo?.split("/") ?? [];
    for (const head of names) {
      if (owner && name) asked.set(`${owner}/${name}#${head}`.toLowerCase(), { owner, name, head, ...(originOwner ? { from: originOwner } : {}) });
      else {
        const found = await askAlone(cwd, head, env);
        if (!found) return undefined;
        alone.push(...found);
      }
    }
  }
  for (const url of question.urls) {
    const at = prAddress(url);
    if (at?.host.toLowerCase() === "github.com")
      asked.set(`${at.owner}/${at.name}/${at.number}`.toLowerCase(), { owner: at.owner, name: at.name, number: at.number, url: at.url });
    else if (at) elsewhere.add(at.url);
  }
  const others = await Promise.all([...elsewhere].map(async (url) => ({ url, pr: await fetchPrByUrl(url, env) })));
  const all = [...asked.values()];
  const answers: PrAnswer[] = [];
  for (let from = 0; from < all.length; from += AT_ONCE) {
    const answer = await ask(all.slice(from, from + AT_ONCE), env);
    if (!answer) return undefined;
    answers.push(answer);
  }
  return {
    ofBranches: [...alone, ...answers.flatMap((one) => one.ofBranches)],
    named: [...others.flatMap(({ pr }) => pr ?? []), ...answers.flatMap((one) => one.named)],
    unread: [...others.flatMap(({ url, pr }) => (pr ? [] : [url])), ...answers.flatMap((one) => one.unread)],
    viewer: answers[0]?.viewer ?? "",
  };
}
