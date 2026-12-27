// Keeps the list of repositories a person's App is installed on true, without holding anything up: looked at again when
// a conversation starts, at most every ten minutes. Agents already running see the change at their next git or gh.
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { type GookoHome, serverEnv } from "../home.ts";
import { readApp } from "./saved.ts";

const REFRESH_MS = 10 * 60_000;
const looking = new Set<string>();

export function refreshAppSoon(home: GookoHome, userId: string): void {
  const app = readApp(home.root, userId);
  const key = `${home.root}\0${userId}`;
  if (!app || looking.has(key) || Date.now() - app.checkedAt < REFRESH_MS) return;
  looking.add(key);
  // A process of its own: through the server's proxy (`httpProxyScope`), and the Keychain is not waited for here.
  const env = { ...serverEnv(home), NODE_USE_ENV_PROXY: "1" };
  execFile(process.execPath, [fileURLToPath(new URL("./helper.ts", import.meta.url)), userId, "refresh"], { env, timeout: 120_000 }, (error, _out, stderr) => {
    looking.delete(key);
    if (error) console.error(`${new Date().toISOString()} ${stderr.trim() || `github-app refresh of ${userId} failed (${error.signal ?? error.code})`}`);
  });
}
