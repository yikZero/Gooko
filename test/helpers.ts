// Shared test scaffolding: a throwaway folder per test file, a git repository with an upstream, quiet git.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ClientError } from "../src/client-errors.ts";
import type { GookoHome } from "../src/home.ts";
import type { Jobs } from "../src/jobs/jobs.ts";
import { isAlive, killCommand } from "../src/signals.ts";
import { type ConversationRow, Store } from "../src/store.ts";

export { scratch } from "./temp.ts";

// Every test's saved secrets use a key of its own, never an item in this Mac's Keychain (src/vault/master-key.ts).
process.env.GOOKO_VAULT_KEY ??= randomBytes(32).toString("hex");

/** Where throwaway folders go: the test file's own (temp.ts). */
export const tmpRoot = () => tmpdir();

/** How long a test waits for something that must happen. It only decides how long a broken one hangs: under load a step that takes 20 ms can take seconds. */
export const PATIENCE_MS = 30_000;

/** Waits until `holds`: for what must happen, in place of a sleep that guesses how long it takes. */
export async function until(holds: () => boolean, what = String(holds), ms = PATIENCE_MS): Promise<void> {
  // Not Date, which a test may have stopped.
  for (const end = performance.now() + ms; !holds(); await new Promise((resolve) => setTimeout(resolve, 5)))
    if (performance.now() > end) throw new Error(`timed out waiting for ${what}`);
}

/** A shell command that runs until the test calls `letGo` on its folder: what a test does meanwhile cannot come too late. */
export const WAITS_FOR_GO = "until [ -e go ]; do sleep 0.02; done";
export const letGo = (folder: string) => writeFileSync(join(folder, "go"), "");

/** `promise`, or a rejection after `ms`; the timer never outlives it (a pending one would hold the test file open). */
export async function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

/** The test's own git, without the person's settings the code under test runs with (test/person-git.mjs). */
export const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd,
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

/** A clone whose remote is named upstream, with one commit on main. */
export function repoWithUpstream(root: string): string {
  const upstream = join(root, "upstream.git");
  git(root, "init", "-q", "--bare", "-b", "main", upstream);
  const repo = join(root, "repo");
  git(root, "clone", "-q", upstream, repo);
  writeFileSync(join(repo, "README.md"), "# repo\n");
  git(repo, "add", "README.md");
  git(repo, "commit", "-qm", "init");
  git(repo, "push", "-q", "origin", "HEAD:main");
  git(repo, "remote", "rename", "origin", "upstream");
  return repo;
}

/** A Gooko home in a temp folder (no Pi login: for code that never starts Pi), its worktrees inside it too. */
export function testHome(root: string): GookoHome {
  const home: GookoHome = { root, piDir: join(root, "pi"), sessionsDir: join(root, "sessions"), httpProxy: "http://127.0.0.1:9" };
  mkdirSync(home.sessionsDir, { recursive: true });
  const settings = join(root, "settings.json");
  if (!existsSync(settings)) writeFileSync(settings, `${JSON.stringify({ worktreeRoot: join(root, "worktrees") })}\n`);
  return home;
}

/** The owner of every test store (testStore) and of what tests make for them. */
export const TEST_USER = "u-test";
/** The test owner's own Gooko conversation. */
export const TEST_MAIN = `main_${TEST_USER}`;

/** A Store whose owner is TEST_USER (a fresh Store makes an owner with a random id). */
export function testStore(path: string): Store {
  const db = new DatabaseSync(path);
  db.exec("CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL)");
  db.prepare("INSERT OR IGNORE INTO users (id, name, role, status, created_at) VALUES (?, 'Owner', 'owner', 'active', 0)").run(TEST_USER);
  db.close();
  return new Store(path);
}

/** For assert.throws/rejects: the error's Chinese text (what a zh-CN client sees) matches `re`. */
export const zhError =
  (re: RegExp) =>
  (error: unknown): boolean => {
    const text = error instanceof ClientError ? error.text.zh : error instanceof Error ? error.message : String(error);
    assert.match(text, re);
    return true;
  };

/** A translator over one locale file's words (apps/desktop/src/locales), for code that takes the app's `t`. */
export const translator = (words: Record<string, string>) => (key: string, vars?: Record<string, string | number>) =>
  (words[key] ?? key).replace(/\{(\w+)\}/g, (_, name: string) => String(vars?.[name] ?? ""));

/**
 * Ends the commands these servers started for `rows`, and waits until they are gone: one asked to stop still writes its
 * exit code beside its log on its way out, into the folder the test is about to remove.
 */
export async function endJobs(servers: readonly Jobs[], rows: readonly ConversationRow[]): Promise<void> {
  // As the last server knows them: to one before it, what ended since still runs.
  const jobs = new Map(servers.flatMap((server) => rows.flatMap((row) => server.list(row))).map((job) => [job.id, job]));
  for (const server of servers) server.stop();
  // Of one that exited or was lost nothing writes any more, and its pid may be another's.
  const left = () =>
    [...jobs.values()].flatMap((job) => (job.state !== "exited" && job.state !== "lost" && job.pid !== undefined && isAlive(-job.pid) ? job.pid : []));
  // Not by one signal to the group: a shell that is just starting its command leaves that behind.
  for (const pid of left()) killCommand(pid);
  await until(() => left().length === 0, "its commands to be gone");
}

/** For a `Jobs` whose host runs no conversations, and so no subagents. */
export const noSubagents = {
  command: () => Promise.reject(new Error("no conversations here")),
  retire: () => Promise.reject(new Error("no conversations here")),
  unretire: () => undefined,
};
