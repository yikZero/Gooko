// The demo's `gh`: answers what Gooko's server asks the GitHub CLI from a file of made-up pull requests, and merges one
// in that file, so the demo shows them without an account and without a request to GitHub. Anything else fails, as `gh`
// without a network would.
//   node scripts/demo/gh.mjs <prs.json> <gh arguments…>
import { readFileSync, renameSync, writeFileSync } from "node:fs";

const [file, command, action, ...rest] = process.argv.slice(2);
const prs = JSON.parse(readFileSync(file, "utf8"));
const option = (flag) => (rest.includes(flag) ? rest[rest.indexOf(flag) + 1] : undefined);
const print = (value) => console.log(JSON.stringify(value));

const graphqlPr = (pr) => ({
  number: pr.number,
  url: pr.url,
  state: pr.state,
  isDraft: false,
  author: pr.author,
  createdAt: pr.createdAt,
  mergedAt: pr.mergedAt,
  closedAt: pr.closedAt,
  mergeable: pr.mergeable,
  headRefOid: pr.headRefOid,
  reviewDecision: null,
  reviewThreads: { pageInfo: { hasPreviousPage: false }, nodes: [] },
  comments: { nodes: [] },
  reviews: { nodes: [] },
  commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { pageInfo: { hasNextPage: false }, nodes: pr.statusCheckRollup } } } }] },
});
/** As the lookup of a session's branches reads one: all of it, its comments counted. */
const wholePr = ({ viewerPermission: _, ...pr }) => ({
  ...pr,
  ...graphqlPr(pr),
  reviewDecision: pr.reviewDecision || null,
  comments: { totalCount: pr.comments.length },
});
/** What its account may do in the repository of these. */
const permission = (found) => ({ viewerPermission: found[0]?.viewerPermission ?? "ADMIN" });

if (command === "auth") {
  console.log("demo");
} else if (command === "pr" && action === "list") {
  print(prs.filter((pr) => pr.headRefName === option("--head")));
} else if (command === "pr" && action === "view") {
  const pr = prs.find((item) => item.url === rest[0] || item.headRefName === rest[0]);
  if (pr) print(pr);
  else process.exitCode = 1;
} else if (command === "pr" && action === "merge") {
  const pr = prs.find((item) => item.number === Number(rest[0]) && new URL(item.url).pathname.startsWith(`/${option("--repo")}/`));
  if (pr?.state === "OPEN" && pr.mergeStateStatus === "BLOCKED") {
    console.error(`X Pull request #${pr.number} is not mergeable: the base branch policy prohibits the merge.`);
    process.exitCode = 1;
  } else if (pr?.state === "OPEN" && pr.mergeable === "MERGEABLE") {
    const at = new Date().toISOString();
    Object.assign(pr, { state: "MERGED", mergedAt: at, closedAt: at });
    // Whole at once: the server may be reading it.
    const written = `${file}.${process.pid}`;
    writeFileSync(written, JSON.stringify(prs));
    renameSync(written, file);
  } else {
    console.error(pr ? `Pull request #${pr.number} is not mergeable` : "no pull requests found");
    process.exitCode = 1;
  }
} else if (command === "api" && action === "graphql") {
  const numbered = (number) => prs.find((pr) => pr.number === Number(number));
  const answers = rest.flatMap((arg) => {
    // `n0=128 n1=131`: one alias for each pull request asked for; `number=128`: that one alone.
    const [, at, number] = /^(?:n(\d+)|number)=(\d+)$/.exec(arg) ?? [];
    if (number) return [[at === undefined ? "repository" : `p${at}`, { pullRequest: numbered(number) ? graphqlPr(numbered(number)) : null }]];
    // `head0=alice/fix number1=131`: those of a branch, and one by its number (src/projects/pr-lookup.ts).
    const [, part, i, value] = /^(head|number)(\d+)=(.+)$/.exec(arg) ?? [];
    if (!part) return [];
    const found = prs.filter((pr) => (part === "head" ? pr.headRefName === value : pr.number === Number(value)));
    return [
      [
        `a${i}`,
        { ...permission(found), ...(part === "head" ? { pullRequests: { nodes: found.map(wholePr) } } : { pullRequest: found[0] ? wholePr(found[0]) : null }) },
      ],
    ];
  });
  print({ data: { viewer: { login: "alice" }, ...Object.fromEntries(answers) } });
} else {
  console.error("the demo has no GitHub");
  process.exitCode = 1;
}
