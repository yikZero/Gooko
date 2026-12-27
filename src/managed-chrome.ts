// A person's own Chrome, started by Gooko and driven through Playwright: one process on one profile folder.
//
// On macOS it is started with `open -g` and without a window, and every page is made in the background: started any
// other way, or by Playwright itself, Chrome comes in front of what the person at the Mac is doing. Playwright then
// joins through Chrome's debugging port. The port listens on 127.0.0.1 only and has no password, so any program of this
// user can use it, as it can read the profile folder (docs/multi-user.md §0.1).
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { promisify } from "node:util";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { JOIN } from "./browser-join.ts";
import { freePort } from "./free-port.ts";
import { isRunning, signalProcess } from "./signals.ts";
import { until } from "./until.ts";

const execFileAsync = promisify(execFile);

const START_MS = 20_000;
const QUIT_MS = 5_000;

const MAC_APPS = ["Google Chrome", "Microsoft Edge", "Brave Browser"] as const;
const LINUX_BINARIES = ["/usr/bin/google-chrome", "/usr/bin/microsoft-edge", "/usr/bin/brave-browser", "/usr/bin/chromium", "/usr/bin/chromium-browser"];

/** The browser to start: an application on macOS, an executable elsewhere. */
export function findChrome(): string | undefined {
  const candidates = process.platform === "darwin" ? MAC_APPS.map((name) => `/Applications/${name}.app`) : LINUX_BINARIES;
  return candidates.find((path) => existsSync(path));
}

/** The process and the debugging port of the browser on a profile. */
export interface ChromeProcess {
  readonly pid: number;
  /** Left out for a browser someone started on the folder without one: Gooko cannot join it. */
  readonly port?: number;
}

/**
 * The browser on `profileDir` among the lines of `ps -o pid=,args=`: not its helpers, which carry the folder as well,
 * nor one on a folder whose name only starts the same. Arguments are not quoted there and the folder may hold spaces,
 * so its end is the next option or the end of the line.
 */
export function chromeOn(profileDir: string, ps: string): ChromeProcess | undefined {
  const option = `--user-data-dir=${profileDir}`;
  for (const line of ps.split("\n")) {
    const at = line.indexOf(option);
    if (at < 0 || / --type=/.test(line)) continue;
    const rest = line.slice(at + option.length);
    if (rest.trim() !== "" && !/^\s+(--|about:)/.test(rest)) continue;
    const pid = Number(/^\s*(\d+)\s/.exec(line)?.[1]);
    // `open` carries the arguments it hands on, for a moment.
    if (!pid || /^\s*\d+\s+(\/usr\/bin\/)?open\s/.test(line)) continue;
    const port = Number(/ --remote-debugging-port=(\d+)/.exec(line)?.[1]);
    return { pid, ...(port ? { port } : {}) };
  }
  return undefined;
}

export async function runningChrome(profileDir: string): Promise<ChromeProcess | undefined> {
  const { stdout } = await execFileAsync("ps", ["-axww", "-o", "pid=,args="], { timeout: 5_000, maxBuffer: 32 * 1024 * 1024 });
  return chromeOn(profileDir, stdout);
}

/** Its port is chosen here: Chrome picks one itself when told 0, but pages then see `navigator.webdriver`. */
const chromeArgs = (profileDir: string, port: number): string[] => [
  `--user-data-dir=${profileDir}`,
  `--remote-debugging-port=${port}`,
  "--no-startup-window",
  // The same key for the profile's sign-ins at every start, and no Keychain prompt on a screen nobody looks at.
  "--use-mock-keychain",
  "--password-store=basic",
  "--no-first-run",
  "--no-default-browser-check",
  "--hide-crash-restore-bubble",
  // It works behind other windows, where Chrome would stop drawing and slow the page's timers down.
  "--disable-backgrounding-occluded-windows",
  "--disable-renderer-backgrounding",
  "--disable-background-timer-throttling",
];

async function start(app: string, args: readonly string[]): Promise<void> {
  if (process.platform === "darwin") {
    await execFileAsync("/usr/bin/open", ["-g", "-n", "-a", app, "--args", ...args], { timeout: START_MS });
    return;
  }
  const child = spawn(app, args, { detached: true, stdio: "ignore" });
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", reject);
  });
  child.unref();
}

/** Ends the browser on a profile, if one runs: asked to quit, so that it writes its cookies, and killed if it does not go. */
export async function quitChrome(profileDir: string): Promise<void> {
  const running = await runningChrome(profileDir);
  if (!running) return;
  const end = (signal: NodeJS.Signals) => {
    signalProcess(running.pid, signal);
    return until(async () => !isRunning(running.pid), QUIT_MS);
  };
  if (!(await end("SIGTERM"))) await end("SIGKILL");
}

const systemEvents = (command: string) =>
  execFileAsync("/usr/bin/osascript", ["-e", `tell application "System Events" to ${command}`], { timeout: 3_000 }).catch(() => undefined);

/** Hides a browser's windows (macOS): asked for every time, since a person can bring them back. */
export async function hideChrome(pid: number): Promise<void> {
  await systemEvents(`set visible of (every process whose unix id is ${pid}) to false`);
}

/** The program in front on this Mac, asked of LaunchServices, which takes no permission. */
export async function frontPid(): Promise<number | undefined> {
  const { stdout: app } = await execFileAsync("/usr/bin/lsappinfo", ["front"], { timeout: 2_000 });
  const { stdout } = await execFileAsync("/usr/bin/lsappinfo", ["info", "-only", "pid", app.trim()], { timeout: 2_000 });
  return Number(/=\s*(\d+)/.exec(stdout)?.[1]) || undefined;
}

export interface OpenOptions {
  /** Another browser than the one `findChrome` finds, and options for it (a container has no sandbox). */
  readonly app?: string;
  readonly args?: readonly string[];
}

/** A person's running browser. Opened again on the same profile it is the same process, with the pages left in it. */
export class ManagedChrome {
  readonly pid: number;
  readonly port: number;
  readonly #browser: Browser;

  private constructor(pid: number, port: number, browser: Browser) {
    this.pid = pid;
    this.port = port;
    this.#browser = browser;
  }

  /** Joins the browser on `profileDir`, started first when there is none. */
  static async open(profileDir: string, options: OpenOptions = {}): Promise<ManagedChrome> {
    const app = options.app ?? findChrome();
    if (!app) throw new Error("no Chrome, Edge or Brave on this computer");
    try {
      return await ManagedChrome.#join(profileDir, app, options);
    } catch {
      // One that cannot be joined (another program had its port, or it hangs) stays so, and holds the profile.
      await quitChrome(profileDir);
      return await ManagedChrome.#join(profileDir, app, options);
    }
  }

  static async #join(profileDir: string, app: string, options: OpenOptions): Promise<ManagedChrome> {
    let running = await runningChrome(profileDir);
    if (!running) {
      mkdirSync(profileDir, { recursive: true, mode: 0o700 });
      await start(app, [...chromeArgs(profileDir, await freePort()), ...(options.args ?? [])]);
      running = await until(() => runningChrome(profileDir), START_MS);
      if (!running) throw new Error("the browser did not start");
    }
    const { pid, port } = running;
    if (!port) throw new Error(`the browser on ${profileDir} (pid ${pid}) runs without a debugging port`);
    // Loaded with the first browser, not with the server.
    const { chromium } = await import("playwright-core");
    let refused: unknown;
    const browser = await until(
      () =>
        chromium.connectOverCDP(`http://127.0.0.1:${port}`, { ...JOIN, timeout: START_MS }).catch((error: unknown) => {
          refused = error;
          return undefined;
        }),
      START_MS,
    );
    if (!browser) throw new Error(`the browser did not take the connection: ${String(refused)}`);
    const chrome = new ManagedChrome(pid, port, browser);
    if ((await chrome.#answeringPid().catch(() => undefined)) !== pid) {
      // Another program took the port first: whose browser that is nobody knows.
      await browser.close();
      throw new Error(`port ${port} belongs to another browser`);
    }
    return chrome;
  }

  get connected(): boolean {
    return this.#browser.isConnected();
  }

  /** The profile's own context: its cookies, sign-ins and pages. */
  get context(): BrowserContext {
    const context = this.#browser.contexts()[0];
    if (!context) throw new Error("the browser has no context");
    return context;
  }

  /** A new page, in the background; the first one in a window of its own, since the browser starts without any. */
  async newPage(): Promise<Page> {
    if (this.context.pages().length > 0) return await this.context.newPage({ background: true });
    const cdp = await this.#browser.newBrowserCDPSession();
    try {
      const page = this.context.waitForEvent("page");
      await Promise.all([page, cdp.send("Target.createTarget", { url: "about:blank", background: true, newWindow: true })]);
      return await page;
    } finally {
      await cdp.detach().catch(() => undefined);
    }
  }

  /** Brings a page and its window in front of everything, for a person to use. Whether it came. */
  async show(page: Page): Promise<boolean> {
    await page.bringToFront();
    if (process.platform !== "darwin") return true;
    await systemEvents(`set frontmost of (every process whose unix id is ${this.pid}) to true`);
    return (await until(async () => (await frontPid()) === this.pid, 2_000)) === true;
  }

  async #answeringPid(): Promise<number | undefined> {
    const cdp = await this.#browser.newBrowserCDPSession();
    try {
      const { processInfo } = await cdp.send("SystemInfo.getProcessInfo");
      return processInfo.find((info) => info.type === "browser")?.id;
    } finally {
      await cdp.detach().catch(() => undefined);
    }
  }
}
