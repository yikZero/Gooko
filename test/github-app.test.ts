// A person's GitHub App (src/github-app): which repository a gh command is about, the tokens and how they are kept, and
// git and gh as an agent runs them, through the real scripts, with a stand-in for GitHub.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Fetch } from "../src/github-app/api.ts";
import { appEnv, readApp, repositoriesOf } from "../src/github-app/saved.ts";
import { ghTarget, repoOfRemotes } from "../src/github-app/target.ts";
import { GitHubApp, missingPermissions } from "../src/github-app/tokens.ts";
import { buildLaunch } from "../src/gooko/launch.ts";
import { git, scratch, TEST_USER, testHome, testStore } from "./helpers.ts";

const PEM = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs1", format: "pem" }) as string;
const WRITE = { contents: "write", pull_requests: "write", issues: "write", workflows: "write", actions: "read", checks: "read", statuses: "read" };

/** GitHub as far as an App asks it: checks who asks, gives tokens for the repositories in `on`. */
function standIn(on: string[], now: () => number = Date.now) {
  const state = { on, minted: [] as { repositories?: string[]; token: string }[], keyWorks: true };
  const answer = (status: number, body: object) => new Response(JSON.stringify(body), { status });
  const fetch: Fetch = async (url, init) => {
    const path = url.replace("https://api.github.com", "");
    const auth = new Headers(init.headers).get("authorization")!.replace("Bearer ", "");
    if (path.startsWith("/app")) {
      const [head, claims, signature] = auth.split(".") as [string, string, string];
      const { iss, iat, exp } = JSON.parse(Buffer.from(claims, "base64url").toString()) as { iss: string; iat: number; exp: number };
      const good = verify("sha256", Buffer.from(`${head}.${claims}`), createPublicKey(PEM), Buffer.from(signature, "base64url"));
      if (!state.keyWorks || !good || iss !== "42" || exp - iat > 600) return answer(401, { message: "A JSON web token could not be decoded" });
    } else if (!state.minted.some((one) => one.token === auth)) return answer(401, { message: "Bad credentials" });
    if (path === "/app") return answer(200, { slug: "acme-bot", html_url: "https://github.com/apps/acme-bot" });
    if (path.startsWith("/app/installations?")) return answer(200, [{ id: 7, account: { login: "acme" }, permissions: WRITE, suspended_at: null }]);
    if (path === "/app/installations/7/access_tokens") {
      const { repositories } = JSON.parse(String(init.body)) as { repositories?: string[] };
      if (repositories?.some((name) => !state.on.includes(`acme/${name}`))) return answer(422, { message: "not accessible to the parent installation" });
      const token = `ghs_42_eyJ${state.minted.length}.${"a1".repeat(200)}.sig-_`;
      state.minted.push({ ...(repositories ? { repositories } : {}), token });
      return answer(201, { token, expires_at: new Date(now() + 3_600_000).toISOString() });
    }
    if (path.startsWith("/installation/repositories"))
      return answer(200, { total_count: state.on.length, repositories: state.on.map((full_name) => ({ full_name })) });
    if (path === "/users/acme-bot%5Bbot%5D") return answer(200, { id: 99 });
    return answer(404, { message: "Not Found" });
  };
  return { state, fetch };
}

/** A home whose scripts find the vault's key as the service has it, not in the environment (an agent's has none). */
function appHome(name: string) {
  const home = testHome(scratch(name));
  mkdirSync(join(home.root, "server"), { recursive: true });
  writeFileSync(join(home.root, "server", "gooko.env"), `GOOKO_VAULT_KEY=${process.env.GOOKO_VAULT_KEY}\n`);
  return home;
}

test("a gh command is the App's only where it is about one repository; what is about an account is the person's", () => {
  const here = () => "acme/here";
  const target = (line: string, env: NodeJS.ProcessEnv = {}) => ghTarget(line.split(" "), env, here);
  for (const [line, repo] of [
    ["pr create --fill", "acme/here"],
    ["pr view 7 --repo acme/app", "acme/app"],
    ["issue list -R=github.com/acme/app", "acme/app"],
    ["pr view --comments https://github.com/acme/app/pull/7", "acme/app"],
    ["pr comment 7 --body https://github.com/other/thing", "acme/here"],
    ["run view 12 --log-failed", "acme/here"],
    ["repo view acme/app --json name", "acme/app"],
    ["repo view", "acme/here"],
    // gh takes flags before the command as well.
    ["-R acme/app pr create --fill", "acme/app"],
    ["--repo acme/app pr comment 7 --body x", "acme/app"],
    ["--repo=acme/app issue list", "acme/app"],
    ["-R=acme/app issue list", "acme/app"],
    ["-R acme/app auth status", undefined],
    ["--hostname git.example.com api repos/acme/app/pulls", undefined],
    ["repo create acme/new --private", undefined],
    ["api repos/acme/app/pulls/7/comments -f body=x", "acme/app"],
    ["api -X POST -f title=x /repos/acme/app/issues", "acme/app"],
    ["api repos/{owner}/{repo}/pulls", "acme/here"],
    ["api graphql -f owner=acme -f name=app -F number=7 -f query=q", "acme/app"],
    ["api graphql -f query=mutation -f t=PRRT_1", "acme/here"],
    ["api user", undefined],
    ["auth status", undefined],
    ["search prs --repo acme/app", undefined],
    ["pr list --repo git.example.com/acme/app", undefined],
  ] as const)
    assert.equal(target(line), repo, line);
  assert.equal(ghTarget(["api", "graphql", "-f", 'query=query{repository(owner:"acme",name:"app"){id}}'], {}, here), "acme/app");
  assert.equal(target("pr list", { GH_REPO: "acme/app" }), "acme/app");
  assert.equal(target("pr list", { GH_HOST: "git.example.com" }), undefined);

  // As gh picks it: the remote it was told, else upstream before origin (a fork's pull requests go there).
  const fork = "remote.origin.url git@github.com:me/app.git\nremote.upstream.url https://github.com/acme/app.git";
  assert.equal(repoOfRemotes(fork), "acme/app");
  assert.equal(repoOfRemotes(`${fork}\nremote.origin.gh-resolved base`), "me/app");
});

test("a token is for one repository, kept until near its end, and none of it or of the key is readable on disk", async () => {
  const home = appHome("github-app-tokens");
  let now = Date.now();
  const github = standIn(["acme/app", "acme/site"], () => now);
  const app = new GitHubApp(home.root, TEST_USER, { fetch: github.fetch, now: () => now });
  const saved = await app.setUp(42, PEM);
  assert.deepEqual([saved.slug, saved.botId, repositoriesOf(saved), missingPermissions(saved)], ["acme-bot", 99, ["acme/app", "acme/site"], []]);

  const first = await app.tokenFor("Acme/App");
  assert.deepEqual(github.state.minted.at(-1), { repositories: ["app"], token: first?.token });
  now += 45 * 60_000;
  assert.equal((await app.tokenFor("acme/app"))?.token, first?.token);
  now += 10 * 60_000;
  const second = await app.tokenFor("acme/app");
  assert.notEqual(second?.token, first?.token);
  assert.equal(await app.tokenFor("other/thing"), undefined);

  const files = readdirSync(join(home.root, "server"), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  const inKey = PEM.split("\n")[3]!;
  for (const entry of files) {
    const text = readFileSync(join(entry.parentPath, entry.name), "utf8");
    assert.ok(!text.includes(inKey) && !text.includes("ghs_"), entry.name);
  }
  app.dispose();
});

test("taken off a repository, the App leaves it to the person; a key GitHub refuses does not", async () => {
  const home = appHome("github-app-gone");
  const github = standIn(["acme/app", "acme/site"]);
  const app = new GitHubApp(home.root, TEST_USER, { fetch: github.fetch });
  await assert.rejects(() => app.setUp(43, PEM), /401/);
  assert.equal(readApp(home.root, TEST_USER), undefined, "an App that does not work is not kept");
  await app.setUp(42, PEM);

  github.state.on.splice(0, 1);
  assert.equal(await app.tokenFor("acme/app"), undefined);
  assert.deepEqual(repositoriesOf(readApp(home.root, TEST_USER)!), ["acme/site"]);

  github.state.keyWorks = false;
  await assert.rejects(() => app.tokenFor("acme/site"), /401/);
  await assert.rejects(() => app.refresh(), /401/);
  const kept = readApp(home.root, TEST_USER)!;
  assert.match(kept.problem ?? "", /401/);
  assert.deepEqual(repositoriesOf(kept), ["acme/site"], "a failed look keeps what was known");

  assert.equal(app.remove(), true);
  assert.deepEqual(appEnv(home.root, TEST_USER, {}), {});
  app.dispose();
});

test("an agent's git and gh are the App in its repositories, whatever the person set up, and the person's everywhere else", async () => {
  const home = appHome("github-app-agent");
  const github = standIn(["acme/app"]);
  const app = new GitHubApp(home.root, TEST_USER, { fetch: github.fetch });
  await app.setUp(42, PEM);
  const token = (await app.tokenFor("acme/app"))!.token;
  app.dispose();

  // The person: SSH for every push, a signing key, a helper of their own; and a gh that says which token it was given.
  const person = scratch("github-app-person");
  writeFileSync(
    join(person, ".gitconfig"),
    '[user]\n\tname = Alice\n\temail = alice@example.com\n[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = false\n[credential]\n\thelper = "!f() { echo username=alice; echo password=alices; }; f"\n[url "git@github.com:"]\n\tpushInsteadOf = https://github.com/\n',
  );
  const bin = join(person, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), `#!/bin/sh\necho "\${GH_TOKEN:-own sign-in} $*"\n`);
  chmodSync(join(bin, "gh"), 0o755);
  const before = { HOME: person, PATH: `${bin}:${process.env.PATH}`, NODE_OPTIONS: "--require /nonexistent.cjs", GIT_TERMINAL_PROMPT: "0" };
  const env = { ...before, ...appEnv(home.root, TEST_USER, before) };
  assert.ok(!JSON.stringify(env).includes("ghs_"));

  const checkout = (url: string) => {
    const dir = scratch("github-app-checkout");
    git(dir, "init", "-q");
    git(dir, "remote", "add", "origin", url);
    const run = (command: string, args: string[], input = "") => execFileSync(command, args, { cwd: dir, env, input, encoding: "utf8" }).trim();
    return {
      gh: (...args: string[]) => run("gh", args),
      config: (key: string) => run("git", ["config", key]),
      pushesTo: () => run("git", ["remote", "get-url", "--push", "origin"]),
      password: (path: string) => /^password=(.*)$/m.exec(run("git", ["credential", "fill"], `protocol=https\nhost=github.com\npath=${path}\n\n`))?.[1],
      commit: () => {
        run("git", ["commit", "-q", "--allow-empty", "-m", "x"]);
        return run("git", ["log", "-1", "--format=%an <%ae> %cn"]);
      },
    };
  };

  for (const url of ["git@github.com:acme/app.git", "https://github.com/acme/app", "ssh://git@github.com/acme/app.git"]) {
    const repo = checkout(url);
    assert.equal(repo.commit(), "acme-bot[bot] <99+acme-bot[bot]@users.noreply.github.com> acme-bot[bot]", url);
    assert.match(repo.pushesTo(), /^https:\/\/github\.com\/acme\/app(\.git)?$/);
    assert.equal(repo.password("acme/app.git"), token);
    assert.equal(repo.password("acme/other.git"), "alices");
    assert.equal(repo.gh("pr", "create", "--title", "two words"), `${token} pr create --title two words`);
    assert.equal(repo.gh("pr", "view", "7", "-R", "acme/other"), "own sign-in pr view 7 -R acme/other");
    assert.equal(repo.gh("-R", "acme/app", "pr", "comment", "7"), `${token} -R acme/app pr comment 7`);
    assert.equal(repo.gh("--version"), "own sign-in --version");
  }
  const other = checkout("https://github.com/acme/app-site.git");
  assert.equal(other.config("user.name"), "Alice");
  assert.equal(other.pushesTo(), "git@github.com:acme/app-site.git");
  assert.equal(other.password("acme/app-site.git"), "alices");
  assert.equal(other.gh("pr", "list"), "own sign-in pr list");

  // The App's key cannot be read: the command fails, it does not go out as the person.
  writeFileSync(join(home.root, "server", "gooko.env"), "");
  const failed = spawnSync("gh", ["pr", "create", "-R", "acme/app"], { env, encoding: "utf8" });
  assert.equal(failed.status, 1);
  assert.equal(failed.stdout, "");
  assert.match(failed.stderr, /Gooko's GitHub App/);
});

test("only the conversations of the person whose App it is are started with it", async () => {
  const home = appHome("github-app-launch");
  const store = testStore(join(home.root, "app.sqlite"));
  const app = new GitHubApp(home.root, TEST_USER, { fetch: standIn(["acme/app"]).fetch });
  await app.setUp(42, PEM);
  app.dispose();
  const member = store.accounts.createMember("Bob").id;
  const ctx = { home, store, activeRunSchedule: () => undefined, sessionPort: () => undefined };
  const launch = (userId: string) => {
    store.upsertConversation({ id: `s-${userId}`, kind: "session", cwd: home.root, title: "x", userId, ownerConversation: `main_${userId}` });
    return buildLaunch(ctx, store.conversation(`s-${userId}`)!);
  };
  const own = await launch(TEST_USER);
  assert.match(own.appendSystemPrompt ?? "", /acme-bot\[bot\].* in acme\/app/);
  assert.equal(own.env?.GIT_CONFIG_KEY_0, "include.path");
  const theirs = await launch(member);
  assert.doesNotMatch(theirs.appendSystemPrompt ?? "", /acme-bot/);
  assert.equal(theirs.env?.GIT_CONFIG_COUNT, undefined);
  assert.doesNotMatch(theirs.env?.PATH ?? "", /github-app/);
  store.close();
});
