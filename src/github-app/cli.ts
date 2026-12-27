// `node src/cli.ts github-app setup | status | remove`: the GitHub App a person's assistants act as (docs/github-app.md).
//   setup --id <App ID> --key <file.pem> [--user <id>]  tries the key with GitHub and saves it sealed; the file is not needed after
//   status [--user <id>]                                asks GitHub where it is installed now
//   remove [--user <id>]                                forgets it: git and gh are the person's own sign-in again
import { readFileSync } from "node:fs";
import http from "node:http";
import { parseArgs } from "node:util";
import { type GookoHome, serverEnv } from "../home.ts";
import { cliCommand } from "../release.ts";
import type { Store } from "../store.ts";
import type { Fetch } from "./api.ts";
import { botLogin, readApp, repositoriesOf, type SavedApp } from "./saved.ts";
import { GitHubApp, missingPermissions } from "./tokens.ts";

function show(app: SavedApp): void {
  const repositories = repositoriesOf(app);
  console.log(`${botLogin(app.slug)}  App ID ${app.appId}  ${app.url}`);
  if (repositories.length) console.log(`installed on: ${repositories.join(", ")}`);
  else console.log(`not installed on any repository yet: install it at ${app.url}/installations/new, then run ${cliCommand()} github-app status`);
  const missing = missingPermissions(app);
  if (missing.length) console.log(`permissions it does not have (some commands will be refused): ${missing.join("; ")}`);
}

export async function githubAppCommand(home: GookoHome, store: Store, args: readonly string[], request?: Fetch): Promise<number> {
  const usage = `usage: ${cliCommand()} github-app setup --id <App ID> --key <file.pem> [--user <id>] | status [--user <id>] | remove [--user <id>]`;
  let values: { id?: string; key?: string; user?: string };
  let sub: string | undefined;
  try {
    const parsed = parseArgs({
      args: [...args],
      allowPositionals: true,
      options: { id: { type: "string" }, key: { type: "string" }, user: { type: "string" } },
    });
    values = parsed.values;
    sub = parsed.positionals[0];
  } catch (error) {
    console.error(`${(error as Error).message}\n${usage}`);
    return 64;
  }
  const userId = values.user ?? store.accounts.owner().id;
  if (!store.accounts.user(userId)) {
    console.error(`no such person: ${userId} (${cliCommand()} members lists them)`);
    return 1;
  }
  const appId = Number(values.id);
  if (!["setup", "status", "remove"].includes(sub ?? "") || (sub === "setup" && !(Number.isInteger(appId) && appId > 0 && values.key))) {
    console.error(usage);
    return 64;
  }
  // GitHub is asked the way the server's own requests go (`httpProxyScope`).
  if (!request) http.setGlobalProxyFromEnv(serverEnv(home));
  const app = new GitHubApp(home.root, userId, request ? { fetch: request } : {});
  try {
    if (sub === "remove") {
      console.log(app.remove() ? "removed: git and gh are the person's own sign-in again. The App itself stays on GitHub." : "no GitHub App was set up");
      return 0;
    }
    if (sub === "setup") {
      show(await app.setUp(appId, readFileSync(values.key!, "utf8")));
      console.log(`The key is saved, sealed with this install's vault: ${values.key} can be deleted.`);
      console.log("Conversations use the App from their next start (one that is running: once it was idle for a while, or after a restart of the server).");
      return 0;
    }
    if (!readApp(home.root, userId)) {
      console.log("no GitHub App is set up: git and gh are the person's own sign-in");
      return 0;
    }
    show(await app.refresh());
    return 0;
  } catch (error) {
    console.error(`github-app: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  } finally {
    app.dispose();
  }
}
