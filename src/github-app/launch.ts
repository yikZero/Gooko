// A person's GitHub App in their conversations: the environment and the words an agent starts with, and the list of
// repositories the App is installed on kept true meanwhile.
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { Launch } from "../conversations.ts";
import { type GookoHome, serverEnv } from "../home.ts";
import { log } from "../log.ts";
import { appEnv, botLogin, readApp, repositoriesOf, type SavedApp } from "./saved.ts";

const NAMED_REPOSITORIES = 8;

/** What an agent is told: who it is on GitHub, and what to do when the App may not do something. */
function note(app: SavedApp): string | undefined {
  const repositories = repositoriesOf(app);
  if (repositories.length === 0) return undefined;
  const more = repositories.length - NAMED_REPOSITORIES;
  const where = `${repositories.slice(0, NAMED_REPOSITORIES).join(", ")}${more > 0 ? ` and ${more} more repositories` : ""}`;
  return `On GitHub you are ${botLogin(app.slug)}, your person's GitHub App, in ${where}: git and gh sign in as it there by themselves, and your commits carry its name (set no other author). Everywhere else, and in \`gh auth status\` and \`gh api user\`, you still have your person's own sign-in. When GitHub says the App may not do something ("Resource not accessible by integration"), say which permission is missing; do not do it with your person's sign-in instead.`;
}

const REFRESH_MS = 10 * 60_000;
const looking = new Set<string>();

/** Looks again where the App is installed, at most every ten minutes, holding nothing up. Agents already running see a change at their next git or gh. */
function refreshSoon(home: GookoHome, userId: string, app: SavedApp): void {
  const key = `${home.root}\0${userId}`;
  if (looking.has(key) || Date.now() - app.checkedAt < REFRESH_MS) return;
  looking.add(key);
  // A process of its own: through the server's proxy (`httpProxyScope`), and the Keychain is not waited for here.
  const args = [fileURLToPath(new URL("./helper.ts", import.meta.url)), userId, "refresh"];
  execFile(process.execPath, args, { env: serverEnv(home), timeout: 120_000 }, (error, _out, stderr) => {
    looking.delete(key);
    if (error) log.warn("github-app", "looking where it is installed failed", { user: userId, error: stderr.trim() || (error.signal ?? error.code) });
  });
}

/** A conversation's launch with its person's App, when they set one up (docs/github-app.md). */
export function withGitHubApp(home: GookoHome, userId: string, launch: Launch): Launch {
  const app = readApp(home.root, userId);
  if (!app) return launch;
  refreshSoon(home, userId, app);
  return {
    ...launch,
    appendSystemPrompt: [launch.appendSystemPrompt, note(app)].filter(Boolean).join("\n\n"),
    env: { ...launch.env, ...appEnv(home.root, userId, launch.env ?? {}) },
  };
}
