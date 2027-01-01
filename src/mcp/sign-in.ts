// Whether an MCP server wants a sign-in its person has not made: most say so only when asked, by refusing to connect.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { GookoHome } from "../home.ts";
import { log } from "../log.ts";
import { personHome } from "../people.ts";
import type { McpServerConfig } from "../protocol.ts";
import { maySignIn } from "./agent.ts";
import { mcpEnv } from "./env.ts";
import type { LoginOutput } from "./login-worker.ts";
import { LOGIN_WORKER, loginWorkerEnv } from "./runtime.ts";

/** How long a server has to answer: whoever asks waits for it (an assistant's tool call, a card). */
const ANSWER_MS = 10_000;

/**
 * Asks the server now, as a sign-in to it would begin, unless its person signed in to it or its config says who they are.
 * One that is down, or says something else, wants none as far as anyone can tell.
 */
export async function asksForSignIn(home: GookoHome, userId: string, server: McpServerConfig, answerMs = ANSWER_MS): Promise<boolean> {
  if (!maySignIn(server)) return false;
  try {
    const { stdout } = await promisify(execFile)(process.execPath, [LOGIN_WORKER, server.name, String(answerMs)], {
      env: loginWorkerEnv(personHome(home, userId), await mcpEnv(home, userId)),
      // It says itself when nobody answered in time; this is for one that is stuck.
      timeout: answerMs + 10_000,
    });
    return (JSON.parse(stdout) as LoginOutput).t === "wanted";
  } catch (error) {
    log.warn("mcp", "could not ask whether a server wants a sign-in", { server: server.name, error });
    return false;
  }
}
