// The demo's window from outside, over Chrome's DevTools protocol.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, type Page } from "playwright-core";
import type { DemoLanguage } from "./story.ts";

/** How long a cold start may take: Vite prepares the app's dependencies the first time. */
const START_MS = 90_000;

/** The words of the app in `language`, by their key. */
export function wordsOf(language: DemoLanguage): Readonly<Record<string, string>> {
  return JSON.parse(readFileSync(new URL(`../../apps/desktop/src/locales/${language}.json`, import.meta.url), "utf8")) as Record<string, string>;
}

/** The app's page at `url`, once there is one. Closing the browser lets go of the window and leaves it open. */
export async function openPage(cdp: number, url: string): Promise<{ readonly browser: Browser; readonly page: Page }> {
  const deadline = Date.now() + START_MS;
  for (;;) {
    const targets = await fetch(`http://127.0.0.1:${cdp}/json/list`)
      .then((res) => res.json() as Promise<{ readonly url: string }[]>)
      .catch(() => []);
    if (targets.some((target) => target.url.startsWith(url))) break;
    if (Date.now() > deadline) throw new Error(`the app's window did not open ${url} within ${START_MS / 1000} s`);
    await sleep(200);
  }
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
  const page = browser
    .contexts()
    .flatMap((context) => context.pages())
    .find((one) => one.url().startsWith(url));
  if (!page) throw new Error(`the window at ${url} closed`);
  return { browser, page };
}

/** From the welcome page into the app, connected to the demo's server. */
export async function getStarted(cdp: number, url: string, language: DemoLanguage): Promise<void> {
  const { browser, page } = await openPage(cdp, url);
  try {
    await page.getByRole("button", { name: wordsOf(language)["onboarding.localTitle"]!, exact: true }).click({ timeout: START_MS });
    await page.locator("[data-main-assistant]").waitFor({ timeout: START_MS });
  } finally {
    await browser.close();
  }
}

export interface RunningDemo {
  readonly page: Page;
  readonly url: string;
  /** Where its data, repositories and worktrees are (`demoPlaces` in seed.ts). */
  readonly folder: string;
  /** Ends its processes and deletes its folder. */
  readonly stop: () => Promise<void>;
}

/** `pnpm demo --dev --hidden` in `language`, with these scenes (scenes.ts), once its window is past the welcome page. */
export async function startDemo(language: DemoLanguage, ...scenes: readonly string[]): Promise<RunningDemo> {
  const demo = spawn(
    process.execPath,
    [fileURLToPath(new URL("main.ts", import.meta.url)), "--dev", "--hidden", "--lang", language, ...scenes.flatMap((name) => ["--scene", name])],
    {
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const said: string[] = [];
  const exited = new Promise<void>((resolve) => demo.once("exit", () => resolve()));
  const started = new Promise<{ readonly cdp: number; readonly url: string; readonly log: string }>((resolve, reject) => {
    for (const stream of [demo.stdout, demo.stderr]) {
      createInterface({ input: stream }).on("line", (line) => {
        said.push(line);
        if (line.startsWith('{"cdp"')) resolve(JSON.parse(line) as { cdp: number; url: string; log: string });
      });
    }
    void exited.then(() => reject(new Error(`the demo did not start:\n${said.slice(-20).join("\n")}`)));
  });
  const end = async () => {
    demo.kill("SIGINT");
    await exited;
  };
  try {
    const { cdp, url, log } = await started;
    const { browser, page } = await openPage(cdp, url);
    return {
      page,
      url,
      folder: dirname(log),
      stop: async () => {
        await browser.close().catch(() => undefined);
        await end();
      },
    };
  } catch (error) {
    await end();
    throw error;
  }
}
