// What the scripts of src/github-app/saved.ts run: `<person> gh <arguments…>` prints the token gh is to use, or nothing
// where the person's own sign-in is; `<person> credential <owner/repo> <get|store|erase>` answers git; `<person> refresh`
// looks where the App is installed now. A token goes to standard output alone, which only its caller reads.
import { execFileSync } from "node:child_process";
import { gookoHome } from "../home.ts";
import { ghTarget, repoOfRemotes } from "./target.ts";
import { GitHubApp } from "./tokens.ts";

const [userId = "", what, ...args] = process.argv.slice(2);
let proxied = false;
const app = new GitHubApp(gookoHome().root, userId, {
  // Most commands use a token kept from before: the proxy of the environment is set up only for those that ask GitHub.
  fetch: async (url, init) => {
    if (!proxied) (await import("node:http")).setGlobalProxyFromEnv();
    proxied = true;
    return fetch(url, init);
  },
});

/** The repository of the folder the command runs in. */
function here(): string | undefined {
  try {
    return repoOfRemotes(execFileSync("git", ["config", "--get-regexp", "^remote\\."], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
  } catch {
    return undefined;
  }
}

try {
  if (what === "gh") {
    const repo = ghTarget(args, process.env, here);
    const token = repo ? await app.tokenFor(repo) : undefined;
    if (token) process.stdout.write(token.token);
  } else if (what === "credential") {
    const [repo = "", action] = args;
    if (action === "get") {
      const token = await app.tokenFor(repo);
      if (!token) throw new Error(`the App is no longer installed on ${repo}; run the command again to use the person's own sign-in`);
      process.stdout.write(`username=x-access-token\npassword=${token.token}\npassword_expiry_utc=${Math.floor(token.expiresAt / 1000)}\n`);
    } else if (action === "erase") app.forget(repo);
  } else if (what === "refresh") await app.refresh();
} catch (error) {
  // Not the person's sign-in instead: what was to be the App's must not go out as them.
  console.error(`Gooko's GitHub App: ${error instanceof Error ? error.message : String(error)}`);
  // git asks no other helper and no terminal then.
  if (what === "credential") process.stdout.write("quit=1\n");
  process.exitCode = 1;
} finally {
  app.dispose();
}
