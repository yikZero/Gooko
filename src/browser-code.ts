// Playwright code an agent wrote, run on a tab of its person's browser in a process of its own (browser-code-worker.ts):
// one that never ends is killed at its limit, and one that crashes takes nothing else with it.
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import type { Page } from "playwright-core";
import type { CodeResult, CodeTask } from "./browser-code-worker.ts";
import { BrowserRefusal } from "./browser-page.ts";
import { killCommand } from "./signals.ts";

const WORKER = fileURLToPath(new URL("./browser-code-worker.ts", import.meta.url));
const DEFAULT_SECONDS = 30;
const MAX_SECONDS = 100;
const OUTPUT_CHARS = 8_000;
/** How long the output may take to end after the process: something it left running can hold it open for good. */
const OUTPUT_END_MS = 1_000;

export interface CodeOutcome {
  /** JSON, or nothing when the code returned nothing. */
  readonly value?: string;
  /** What it printed, its end when that is long. */
  readonly output?: string;
}

async function targetOf(page: Page): Promise<string> {
  const cdp = await page.context().newCDPSession(page);
  try {
    return (await cdp.send("Target.getTargetInfo")).targetInfo.targetId;
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}

/** Runs `code` with `page` as the tab, in the folder `dir`. */
export async function runCode(page: Page, port: number, args: Readonly<Record<string, unknown>>, dir: string): Promise<CodeOutcome> {
  if (typeof args.code !== "string" || !args.code.trim()) throw new BrowserRefusal("INVALID_ARGS", "run_code needs code.");
  const seconds = Math.min(Math.max(Number(args.timeout_seconds) || DEFAULT_SECONDS, 1), MAX_SECONDS);
  const task: CodeTask = { port, target: await targetOf(page), code: args.code };
  mkdirSync(dir, { recursive: true });
  // Nothing of the server's environment, which holds what is the server's alone. A group of its own, to end with it.
  const child = spawn(process.execPath, [WORKER], {
    cwd: dir,
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: homedir(), LANG: "en_US.UTF-8" },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
    detached: true,
  });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) {
    stream!.setEncoding("utf8").on("data", (text: string) => {
      output = (output + text).slice(-OUTPUT_CHARS);
    });
  }
  let late = false;
  // With what it started in groups of their own.
  const end = () => child.pid && killCommand(child.pid);
  const limit = setTimeout(() => {
    late = true;
    end();
  }, seconds * 1_000);
  try {
    const result = await new Promise<CodeResult>((resolve, reject) => {
      let said: CodeResult | undefined;
      child.on("message", (message) => {
        said = message as CodeResult;
      });
      child.on("error", reject);
      const ended = (status: number | null, signal: NodeJS.Signals | null) =>
        resolve(said ?? { error: `The code's process ended (${signal ?? `exit ${status}`}) before it was done.` });
      // Once its output is all here as well.
      child.on("close", ended);
      child.on("exit", (status, signal) => setTimeout(ended, OUTPUT_END_MS, status, signal).unref());
      child.send(task, (error) => error && reject(error));
    });
    const printed = output.trim() ? { output: output.trim() } : {};
    const tail = printed.output ? ` It printed: ${printed.output}` : "";
    if (late)
      throw new BrowserRefusal(
        "TIMEOUT",
        `The code was stopped after ${seconds} s (timeout_seconds, at most ${MAX_SECONDS}). What it had done stays done.${tail}`,
      );
    if (result.error !== undefined) throw new BrowserRefusal("CODE_FAILED", `${result.error}${tail}`);
    return { ...(result.value !== undefined ? { value: result.value } : {}), ...printed };
  } finally {
    clearTimeout(limit);
    end();
    child.stdout?.destroy();
    child.stderr?.destroy();
  }
}
