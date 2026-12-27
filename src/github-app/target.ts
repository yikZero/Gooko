// Which repository a `gh` command is about, so that the App's token is used only for one the App is installed on.
// Undefined for what is about an account (`gh auth`, `gh api user`, `gh search`): the person's own sign-in answers it.
import { parseGitHubSlug } from "../projects/github.ts";

/** Commands that are about an account, never a repository; the `gh` script passes them on without asking (saved.ts). */
export const ACCOUNT_COMMANDS = new Set(
  "alias attestation auth codespace completion config extension gist gpg-key help org project search ssh-key status version".split(" "),
);
/** `gh repo` commands that name a new repository or list an account's. */
const ACCOUNT_REPO_COMMANDS = new Set(["create", "fork", "list", "gitignore", "license"]);
/** Flags of `gh api` followed by a value. */
const API_VALUE_FLAGS = new Set("-F --field -f --raw-field -H --header --hostname --input -q --jq -X --method -p --preview -t --template --cache".split(" "));
/** Flags whose value is text a person wrote, where an address is not what the command is about. */
const TEXT_FLAGS = new Set("-b --body -F --body-file -t --title -c --comment --subject -n --notes -q --jq --search -S".split(" "));

/** `owner/repo`, `github.com/owner/repo` or an address, as `--repo` and GH_REPO take it; undefined on another host. */
function named(text: string): string | undefined {
  const address = parseGitHubSlug(text)?.slug;
  if (address) return address;
  const [repo, owner, host = "github.com", ...more] = text.split("/").reverse();
  return owner && repo && more.length === 0 && host.toLowerCase() === "github.com" ? `${owner}/${repo}` : undefined;
}

/** The repository of a page's address (`https://github.com/acme/app/pull/7`). */
function ofPage(text: string): string | undefined {
  const match = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)(?:[/?#]\S*)?$/i.exec(text);
  return match ? `${match[1]}/${match[2]!.replace(/\.git$/, "")}` : undefined;
}

function flagValue(args: readonly string[], long: string, short?: string): string | undefined {
  for (const [i, arg] of args.entries()) {
    if (arg === long || (short && arg === short)) return args[i + 1];
    if (arg.startsWith(`${long}=`)) return arg.slice(long.length + 1);
    if (short && arg.startsWith(short) && !arg.startsWith("--")) return arg.slice(short.length).replace(/^=/, "");
  }
  return undefined;
}

/** `gh api`: the endpoint's repository, or the one a GraphQL query names. */
function ofApi(args: readonly string[], here: () => string | undefined): string | undefined {
  let endpoint = "";
  const fields = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!arg.startsWith("-")) endpoint ||= arg;
    else if (API_VALUE_FLAGS.has(arg)) {
      const [name = "", ...value] = (args[++i] ?? "").split("=");
      if (/^(-f|-F|--field|--raw-field)$/.test(arg)) fields.set(name, value.join("="));
    }
  }
  if (endpoint === "graphql") {
    const inQuery = /\brepository\s*\(\s*owner\s*:\s*"([\w.-]+)"\s*,?\s*name\s*:\s*"([\w.-]+)"/.exec(fields.get("query") ?? "");
    if (inQuery) return `${inQuery[1]}/${inQuery[2]}`;
    const owner = fields.get("owner") ?? fields.get("o");
    const name = fields.get("name") ?? fields.get("repo") ?? fields.get("n") ?? fields.get("r");
    // A thread or a comment by its id alone: one of the repository the command runs in.
    return owner && name ? `${owner}/${name}` : here();
  }
  const [root, owner, repo] = endpoint
    .replace(/^https:\/\/api\.github\.com/, "")
    .replace(/^\//, "")
    .split(/[/?]/);
  if (root !== "repos" || !owner || !repo) return undefined;
  return /^[{:]/.test(owner) || /^[{:]/.test(repo) ? here() : `${owner}/${repo}`;
}

/** Where the command begins: gh takes flags before it too (`gh -R acme/app pr create`), each with its value beside it. */
function commandAt(args: readonly string[]): number {
  let at = 0;
  for (let arg = args[0]; arg?.startsWith("-"); arg = args[at]) at += arg.includes("=") || (!arg.startsWith("--") && arg.length > 2) ? 1 : 2;
  return at;
}

/** The repository `gh <args>` acts on, `here` being the one of the folder it runs in. */
export function ghTarget(args: readonly string[], env: NodeJS.ProcessEnv, here: () => string | undefined): string | undefined {
  const [command = "", sub = "", ...rest] = args.slice(commandAt(args));
  if (!command || ACCOUNT_COMMANDS.has(command)) return undefined;
  const host = flagValue(args, "--hostname") ?? env.GH_HOST;
  if (host && host.toLowerCase() !== "github.com") return undefined;
  const elsewhere = env.GH_REPO?.trim();
  const base = () => (elsewhere ? named(elsewhere) : here());
  if (command === "api") return ofApi([sub, ...rest], base);
  if (command === "repo") {
    if (ACCOUNT_REPO_COMMANDS.has(sub)) return undefined;
    const [name] = rest;
    return name && !name.startsWith("-") ? named(name) : base();
  }
  const repo = flagValue(args, "--repo", "-R");
  if (repo) return named(repo);
  for (const [i, arg] of args.entries()) {
    const page = i > 0 && !TEXT_FLAGS.has(args[i - 1]!) ? ofPage(arg) : undefined;
    if (page) return page;
  }
  return base();
}

/**
 * The repository gh takes a folder to be about, from `git config --get-regexp '^remote\.'`: the remote chosen with
 * `gh repo set-default`, else upstream, github, origin, then any other.
 */
export function repoOfRemotes(config: string): string | undefined {
  const remotes = new Map<string, { slug?: string; resolved?: string }>();
  for (const line of config.split("\n")) {
    const match = /^remote\.(.+)\.(url|gh-resolved) (.+)$/.exec(line);
    if (!match) continue;
    const remote = remotes.get(match[1]!) ?? {};
    if (match[2] === "url") remote.slug ??= parseGitHubSlug(match[3]!)?.slug;
    else remote.resolved = match[3]!;
    remotes.set(match[1]!, remote);
  }
  for (const { slug, resolved } of remotes.values()) if (resolved) return resolved === "base" ? slug : named(resolved);
  const order = ["upstream", "github", "origin"];
  const rank = (name: string) => (order.includes(name) ? order.indexOf(name) : order.length);
  return [...remotes].filter(([, remote]) => remote.slug).sort(([a], [b]) => rank(a) - rank(b))[0]?.[1].slug;
}
