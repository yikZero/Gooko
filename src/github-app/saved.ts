// What an install keeps of a person's GitHub App (docs/github-app.md): `server/github-app/<person>/app.json` with the
// App, its bot account and the repositories it is installed on, none of it secret, and what is made from it for that person's
// agents: git's settings, a `gh` in front of the real one, and git's credential helper. The key is sealed apart (tokens.ts).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { compileCache } from "../agent/compile-cache.ts";
import { writeFileAtomic } from "../atomic-write.ts";
import { ownNodeCommand, shellQuote } from "../vault/helper.ts";
import type { Installation } from "./api.ts";
import { ACCOUNT_COMMANDS } from "./target.ts";

export interface SavedApp {
  readonly appId: number;
  /** The App's name in addresses; its account is `<slug>[bot]`. */
  readonly slug: string;
  /** The id of that account, for the address its commits carry. */
  readonly botId: number;
  readonly url: string;
  readonly installations: readonly (Installation & { readonly repositories: readonly string[] })[];
  readonly checkedAt: number;
  /** Why the last look at GitHub failed; what was known before is kept. */
  readonly problem?: string;
}

/** The App's account as GitHub's pages write it. */
export const botLogin = (slug: string): string => `${slug}[bot]`;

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

/** The Apps of this install's people. */
export function savedApps(root: string): { readonly userId: string; readonly app: SavedApp }[] {
  let people: string[];
  try {
    people = readdirSync(appsDir(root));
  } catch {
    return [];
  }
  return people.flatMap((userId) => {
    const app = readApp(root, userId);
    return app ? [{ userId, app }] : [];
  });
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
    `\tname = ${gitQuote(botLogin(app.slug))}`,
    `\temail = ${gitQuote(`${app.botId}+${botLogin(app.slug)}@users.noreply.github.com`)}`,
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
function writeAgentFiles(root: string, userId: string, app: SavedApp): void {
  const dir = appDir(root, userId);
  const { main, bot } = gitSettings(root, userId, app);
  writeFileAtomic(join(dir, "bot.gitconfig"), bot, 0o600);
  writeFileAtomic(join(dir, "gitconfig"), main, 0o600);
  const { clean, run } = ownNodeCommand(root, new URL("./helper.ts", import.meta.url));
  const helper = `NODE_COMPILE_CACHE=${shellQuote(compileCache(root))} ${run} ${shellQuote(userId)}`;
  const own = binDir(root, userId);
  const scripts = {
    // `store` comes after every sign-in that worked: nothing to do.
    "git-credential": [`[ "$2" = store ] && exit 0`, clean, `${helper} credential "$@"`],
    gh: [
      `IFS=:; for dir in $PATH; do if [ "$dir" != ${shellQuote(own)} ] && [ -x "$dir/gh" ]; then gh=$dir/gh; break; fi; done; unset IFS`,
      `[ -n "\${gh:-}" ] || { echo "gh: command not found" >&2; exit 127; }`,
      `case "\${1:-}" in ""|-h|--help|--version|${[...ACCOUNT_COMMANDS].join("|")}) exec "$gh" "$@" ;; esac`,
      "# A token given on purpose stays the one used.",
      `if [ -z "\${GH_TOKEN:-}\${GITHUB_TOKEN:-}" ]; then`,
      `  token=$(${clean}; ${helper} gh "$@" </dev/null) || exit 1`,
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
  for (const { userId, app } of savedApps(root)) writeAgentFiles(root, userId, app);
}

/**
 * What makes git and gh of a person's agents act as their App, on top of the environment they start with; nothing without
 * an App. No token is in it: each command asks for one, so none is ever too old, nor printed with the environment.
 */
export function appEnv(root: string, userId: string, env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  if (!readApp(root, userId)) return {};
  const count = Number(env.GIT_CONFIG_COUNT) || 0;
  return {
    PATH: `${binDir(root, userId)}:${env.PATH ?? process.env.PATH ?? "/usr/bin:/bin"}`,
    GIT_CONFIG_COUNT: String(count + 1),
    [`GIT_CONFIG_KEY_${count}`]: "include.path",
    [`GIT_CONFIG_VALUE_${count}`]: join(appDir(root, userId), "gitconfig"),
  };
}
