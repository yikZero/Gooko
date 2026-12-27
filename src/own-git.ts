// git in Gooko's own repositories: an assistant's home, the shared skills, the projects' settings. Without the person's
// global settings: their signing would wait for a passphrase, their hooks would run, and with
// `status.showUntrackedFiles = no` nothing new was ever committed.
import { execFile, execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { gitAvailable } from "./git-available.ts";

const execFileAsync = promisify(execFile);
const TIMEOUT_MS = 15_000;

const argsFor = (dir: string, args: readonly string[]) => ["-c", "user.name=Gooko", "-c", "user.email=gooko@localhost", "-C", dir, ...args];
const env = () => ({ ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" });

/** Runs git in `dir` and gives back what it printed; throws when it fails. */
export const ownGit = (dir: string, ...args: string[]): Promise<string> =>
  execFileAsync("git", argsFor(dir, args), { env: env(), timeout: TIMEOUT_MS }).then((r) => r.stdout);

/** Makes `dir` a repository of Gooko's; false when it is one already, or git is not there (yet). */
export function initOwnRepo(dir: string): boolean {
  if (existsSync(join(dir, ".git")) || !gitAvailable()) return false;
  execFileSync("git", argsFor(dir, ["init", "-q", "-b", "main"]), { env: env(), stdio: "ignore", timeout: TIMEOUT_MS });
  return true;
}
