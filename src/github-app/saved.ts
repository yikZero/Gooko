// What an install keeps of a person's GitHub App (docs/github-app.md): `server/github-app/<person>/app.json` with the
// App, its bot account and the repositories it is installed on, none of it secret, and what is made from it for that person's
// agents: git's settings, a `gh` in front of the real one, and git's credential helper. The key is sealed apart (tokens.ts).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeFileAtomic } from "../atomic-write.ts";
import type { GookoHome } from "../home.ts";
import { keyFilePath } from "../vault/master-key.ts";

export interface SavedApp {
  readonly appId: number;
  /** The App's name in addresses; its account is `<slug>[bot]`. */
  readonly slug: string;
  /** The id of that account, for the address its commits carry. */
  readonly botId: number;
  readonly url: string;
  readonly installations: readonly { readonly id: number; readonly repositories: readonly string[]; readonly permissions: Readonly<Record<string, string>> }[];
  readonly checkedAt: number;
  /** Why the last look at GitHub failed; what was known before is kept. */
  readonly problem?: string;
}

const appsDir = (root: string) => join(root, "server", "github-app");
export const appDir = (root: string, userId: string): string => join(appsDir(root), userId);
const binDir = (root: string, userId: string) => join(appDir(root, userId), "bin");

export function readApp(root: string, userId: string): SavedApp | undefined {
  try {
    const app = JSON.parse(readFileSync(join(appDir(root, userId), "app.json"), "utf8")) as SavedApp;
    return Number.isInteger(app.appId) && typeof app.slug === "string" && Array.isArray(app.installations) ? app : undefined;
  } catch {
    return undefined;
  }
}

/** The people of this install who have an App. */
export function peopleWithApp(root: string): string[] {
  try {
    return readdirSync(appsDir(root)).filter((userId) => readApp(root, userId));
  } catch {
    return [];
  }
}

export const repositoriesOf = (app: SavedApp): string[] => app.installations.flatMap((one) => one.repositories);

/** The installation that covers a repository, and the repository as GitHub spells it. */
export function installationFor(app: SavedApp, repo: string): { readonly id: number; readonly repo: string } | undefined {
  for (const { id, repositories } of app.installations) {
    const match = repositories.find((one) => one.toLowerCase() === repo.toLowerCase());
    if (match) return { id, repo: match };
  }
  return undefined;
}

export function saveApp(root: string, userId: string, app: SavedApp): void {
  writeFileAtomic(join(appDir(root, userId), "app.json"), `${JSON.stringify(app, null, 2)}\n`, 0o600);
  writeAgentFiles(root, userId, app);
}

const shellQuote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;
/** A value in git's config syntax. */
const gitQuote = (text: string) => `"${text.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

/**
 * Git's settings for the agents, in two files. `gitconfig` takes in `bot.gitconfig` only in a repository with a remote
 * on the App's list: anywhere else git stays as the person set it up. That one names the bot as author, sends every way
 * of writing the remote over HTTPS (the person's SSH key would push as them, also through an `insteadOf` of
 * theirs: git takes the longest match) and asks the credential helper, for the App's repositories alone.
 */
function gitSettings(root: string, userId: string, app: SavedApp): { readonly main: string; readonly bot: string } {
  const botFile = join(appDir(root, userId), "bot.gitconfig");
  const helper = shellQuote(join(binDir(root, userId), "git-credential"));
  const main: string[] = [];
  const bot = [
    "[user]",
    `\tname = ${gitQuote(`${app.slug}[bot]`)}`,
    `\temail = ${gitQuote(`${app.botId}+${app.slug}[bot]@users.noreply.github.com`)}`,
    // The person's signing key does not belong to the bot: GitHub would show its commits as unverified.
    "[commit]",
    "\tgpgSign = false",
    "[tag]",
    "\tgpgSign = false",
  ];
  for (const repo of repositoriesOf(app)) {
    const https = `https://github.com/${repo}`;
    // Git compares the case of a path, GitHub does not.
    const spellings = [...new Set([repo, repo.toLowerCase()])].flatMap((name) => [
      `https://github.com/${name}`,
      `git@github.com:${name}`,
      `ssh://git@github.com/${name}`,
    ]);
    for (const url of [...spellings, `https://*@github.com/${repo}`])
      for (const end of ["", ".git"]) main.push(`[includeIf ${gitQuote(`hasconfig:remote.*.url:${url}${end}`)}]`, `\tpath = ${gitQuote(botFile)}`);
    bot.push(`[url ${gitQuote(https)}]`, ...spellings.flatMap((url) => [`\tinsteadOf = ${gitQuote(url)}`, `\tpushInsteadOf = ${gitQuote(url)}`]));
    // The empty one first drops the person's own helpers (gh, the Keychain) for this address.
    for (const end of ["", ".git"]) bot.push(`[credential ${gitQuote(`${https}${end}`)}]`, "\thelper =", `\thelper = ${gitQuote(`!${helper} ${repo}`)}`);
  }
  return { main: `${main.join("\n")}\n`, bot: `${bot.join("\n")}\n` };
}

/** Writes what a person's agents use from their App. The scripts run this install's Node and code, wherever an update put them. */
function writeAgentFiles(root: string, userId: string, app: SavedApp, node = process.execPath, env: NodeJS.ProcessEnv = process.env): void {
  const dir = appDir(root, userId);
  const { main, bot } = gitSettings(root, userId, app);
  writeFileAtomic(join(dir, "bot.gitconfig"), bot, 0o600);
  writeFileAtomic(join(dir, "gitconfig"), main, 0o600);
  const entry = fileURLToPath(new URL("./helper.ts", import.meta.url));
  const keyFile = env.GOOKO_VAULT_KEY_FILE?.trim() ? `GOOKO_VAULT_KEY_FILE=${shellQuote(keyFilePath(root, env)!)} ` : "";
  // As in src/vault/helper.ts: nothing of a project's variables may load code into it or point it at another key.
  const helper = [
    "unset NODE_OPTIONS NODE_PATH GOOKO_VAULT_KEY GOOKO_VAULT_KEY_FILE",
    `GOOKO_HOME=${shellQuote(root)} ${keyFile}NODE_USE_ENV_PROXY=1 exec ${shellQuote(node)} ${shellQuote(entry)} ${shellQuote(userId)}`,
  ];
  const own = binDir(root, userId);
  const scripts = {
    "git-credential": [...helper.slice(0, 1), `${helper[1]} credential "$@"`],
    gh: [
      `IFS=:; for dir in $PATH; do if [ "$dir" != ${shellQuote(own)} ] && [ -x "$dir/gh" ]; then gh=$dir/gh; break; fi; done; unset IFS`,
      `[ -n "\${gh:-}" ] || { echo "gh: command not found" >&2; exit 127; }`,
      "# A token given on purpose stays the one used.",
      `if [ -z "\${GH_TOKEN:-}\${GITHUB_TOKEN:-}" ]; then`,
      `  token=$(${helper[0]}; ${helper[1]} gh "$@" </dev/null) || exit 1`,
      `  if [ -n "$token" ]; then GH_TOKEN=$token; export GH_TOKEN; fi`,
      "fi",
      `exec "$gh" "$@"`,
    ],
  };
  for (const [name, lines] of Object.entries(scripts)) {
    writeFileAtomic(
      join(own, name),
      ["#!/bin/sh", "# Written by Gooko: git and gh as the person's GitHub App (docs/github-app.md).", ...lines, ""].join("\n"),
      0o700,
    );
  }
}

/** Again at every server start: an update moves the Node and the code the scripts run. */
export function rewriteAgentFiles(root: string): void {
  for (const userId of peopleWithApp(root)) writeAgentFiles(root, userId, readApp(root, userId)!);
}

/**
 * What makes git and gh of a person's agent act as their App, on top of the environment it starts with; nothing without
 * an App. No token is in it: each command asks for one, so none is ever too old, nor printed with the environment.
 */
export function appEnv(home: Pick<GookoHome, "root">, userId: string, env: Readonly<Record<string, string>>): Record<string, string> {
  if (!readApp(home.root, userId)) return {};
  const count = Number(env.GIT_CONFIG_COUNT) || 0;
  return {
    PATH: `${binDir(home.root, userId)}:${env.PATH ?? process.env.PATH ?? "/usr/bin:/bin"}`,
    GIT_CONFIG_COUNT: String(count + 1),
    [`GIT_CONFIG_KEY_${count}`]: "include.path",
    [`GIT_CONFIG_VALUE_${count}`]: join(appDir(home.root, userId), "gitconfig"),
  };
}

const NAMED_REPOSITORIES = 8;

/** What an agent is told of it: who it is on GitHub, and what to do when the App may not do something. */
export function appNote(home: Pick<GookoHome, "root">, userId: string): string | undefined {
  const app = readApp(home.root, userId);
  const repositories = app ? repositoriesOf(app) : [];
  if (!app || repositories.length === 0) return undefined;
  const where =
    repositories.length > NAMED_REPOSITORIES
      ? `${repositories.slice(0, NAMED_REPOSITORIES).join(", ")} and ${repositories.length - NAMED_REPOSITORIES} more repositories`
      : repositories.join(", ");
  return `On GitHub you are ${app.slug}[bot], your person's GitHub App, in ${where}: git and gh sign in as it there by themselves, and your commits carry its name (set no other author). Everywhere else, and in \`gh auth status\` and \`gh api user\`, you still have your person's own sign-in. When GitHub says the App may not do something ("Resource not accessible by integration"), say which permission is missing; do not do it with your person's sign-in instead.`;
}
