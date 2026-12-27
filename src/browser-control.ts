// A person's managed browser: a Chrome of their own (src/managed-chrome.ts), its logins kept in their folder, driven in
// the background through Playwright. Their conversations take it in turn (lease `browser:<userId>`).
//
// It starts with the first call and quits IDLE_MS after the last. When it went away in between, the next call starts it
// again and says so. A call that failed is never made again here: what it did to the page nobody knows.
import { randomBytes } from "node:crypto";
import { closeSync, mkdirSync, openSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { extname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Dialog, Download, Page } from "playwright-core";
import { runCode } from "./browser-code.ts";
import { consoleOf, network, storage, textOrFile } from "./browser-inspect.ts";
import {
  ACTION_MS,
  BrowserRefusal,
  click,
  clipOf,
  fillForm,
  goTo,
  outlineOf,
  pointer,
  refusal,
  screenshot,
  select,
  type,
  upload,
  waitFor,
} from "./browser-page.ts";
import { outlineLines, outlinePart } from "./browser-snapshot.ts";
import { BROWSER_TOOLS, OPENS_TABS, PAGE_BOUND, TOOLS } from "./browser-tools.ts";
import { validateBrowserUrl } from "./browser-urls.ts";
import { clientError } from "./client-errors.ts";
import { safeFileName } from "./files/types.ts";
import type { LeaseInfo, LeaseManager, ResourceName } from "./lease.ts";
import { findChrome, hideChrome, ManagedChrome, type OpenOptions, quitChrome, runningChrome } from "./managed-chrome.ts";

/** How long after the last call (or sign-in window) the browser is kept running. */
const IDLE_MS = 30 * 60_000;
/** How soon after an action a tab it opens is there. */
const NEW_TAB_MS = 300;
const NEW_TAB_LOAD_MS = 5_000;
/**
 * The most a call takes, past the limits its steps have of their own: a page whose script never ends answers nothing,
 * and Playwright waits for some answers without a limit.
 */
const CALL_MS = 90_000;
/** Those that wait longer on purpose: for a file, or for the agent's code. */
const LONG_CALL_MS: Readonly<Record<string, number>> = { open: 200_000, download: 200_000, run_code: 130_000 };
const DOWNLOAD_START_MS = 30_000;
const DOWNLOAD_MS = 120_000;

type Args = Readonly<Record<string, unknown>>;

export interface BrowserStatus {
  /** A browser Gooko can start is on the host. */
  readonly available: boolean;
  readonly running: boolean;
  readonly profileDir: string;
  readonly tabCount: number;
  readonly lease?: LeaseInfo;
}

interface TabView {
  readonly tab: string;
  readonly title: string;
  readonly url: string;
}

interface DialogView {
  readonly type: string;
  readonly message: string;
  readonly default_value?: string;
}

interface DownloadedFile {
  readonly path: string;
  readonly bytes: number;
}

export interface BrowserCallResult {
  readonly ok: boolean;
  readonly code?: string;
  readonly error?: string;
  readonly data?: unknown;
  readonly imagePath?: string;
  readonly mimeType?: "image/jpeg";
  /** The action opened a tab: following calls use it. */
  readonly new_tab?: TabView;
  /** The page shows a JavaScript dialog and waits for an answer to it. */
  readonly dialog?: DialogView;
  /** Files that arrived without the download tool. */
  readonly downloads?: readonly DownloadedFile[];
  /** The browser had to be started again: what was open before is gone. */
  readonly restarted?: { readonly previous_urls: readonly string[] };
}

type Done = Omit<BrowserCallResult, "ok" | "code" | "error">;

interface Tab {
  readonly id: string;
  readonly page: Page;
  dialog?: Dialog;
  /** Told when the page shows a dialog, while an action waits: the page answers nothing until it is closed. */
  onDialog?: (dialog: Dialog) => void;
  crashed?: boolean;
  /** The lines of the last snapshot, for its `continuation`. */
  outline?: readonly string[];
}

export interface BrowserOptions extends OpenOptions {
  /** Tests: when an unused browser quits. */
  readonly idleMs?: number;
  /** Tests: the most a call takes. */
  readonly callMs?: number;
}

const dialogView = (dialog: Dialog): DialogView => ({
  type: dialog.type(),
  message: dialog.message(),
  ...(dialog.defaultValue() ? { default_value: dialog.defaultValue() } : {}),
});

/** An empty file under a name nothing in `dir` has yet, so that two downloads at once never share one. */
function newFile(dir: string, name: string): string {
  mkdirSync(dir, { recursive: true });
  const extension = extname(name);
  const stem = name.slice(0, name.length - extension.length);
  for (let n = 1; ; n += 1) {
    const path = join(dir, n === 1 ? name : `${stem}-${n}${extension}`);
    try {
      closeSync(openSync(path, "wx"));
      return path;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}

/** The page's address and title; one that shows a dialog or is busy does not tell its title. */
async function viewOf(tab: Tab): Promise<TabView> {
  const title = tab.dialog ? "" : await Promise.race([tab.page.title().catch(() => ""), sleep(1_000, "")]);
  return { tab: tab.id, title, url: tab.page.url() };
}

export class BrowserController {
  readonly profileDir: string;
  readonly #leases: LeaseManager;
  readonly #resource: ResourceName;
  readonly #options: BrowserOptions;
  #chrome: ManagedChrome | undefined;
  #opening: Promise<ManagedChrome> | undefined;
  #quitting: Promise<void> | undefined;
  readonly #tabs = new Map<string, Tab>();
  #tabCount = 0;
  /** The tab a call without `tab` acts on. */
  #current: string | undefined;
  /** What was open after the last call, to say when the browser had to be started again; nothing before its first start. */
  #lastUrls: readonly string[] | undefined;
  #restartedFrom: readonly string[] | undefined;
  /** Where downloads go: the folder of the conversation that acted last, or the person's own after they took the window. */
  #downloadDir = join(homedir(), "Downloads");
  readonly #arrived: DownloadedFile[] = [];
  #onDownload: ((saved: Promise<DownloadedFile>) => void) | undefined;
  #busy = 0;
  #idle: NodeJS.Timeout | undefined;

  /** `userId`'s browser on their folder; the lease is named after them. */
  constructor(userId: string, profileDir: string, leases: LeaseManager, options: BrowserOptions = {}) {
    this.profileDir = profileDir;
    this.#leases = leases;
    this.#resource = `browser:${userId}`;
    this.#options = options;
  }

  status(): BrowserStatus {
    const running = this.#chrome?.connected === true;
    return {
      available: (this.#options.app ?? findChrome()) !== undefined,
      running,
      profileDir: this.profileDir,
      tabCount: running ? this.#tabs.size : 0,
      lease: this.#leases.inspect(this.#resource),
    };
  }

  listTools(names?: readonly string[]) {
    if (Array.isArray(names) && names.length > 0) {
      const wanted = new Set(names);
      return { tools: BROWSER_TOOLS.filter((t) => wanted.has(t.name)), missing: names.filter((n) => !TOOLS.has(n)) };
    }
    return {
      tools: BROWSER_TOOLS.map(({ name, description, mutating }) => ({ name, description, ...(mutating ? { mutating: true } : {}) })),
      hint: "Start with snapshot (or open), act on its refs, snapshot again to check. Call browser_list_tools with `names` for parameters.",
    };
  }

  async callTool(conversationId: string, name: string, args: Args, evidenceDir: string): Promise<BrowserCallResult> {
    if (!TOOLS.has(name)) return { ok: false, code: "UNKNOWN_TOOL", error: `Unknown browser tool "${name}". Call browser_list_tools first.` };
    if (name === "release_lease") return { ok: true, data: { released: this.#leases.release(this.#resource, conversationId) } };
    if (!this.status().available) {
      return { ok: false, code: "NO_BROWSER", error: "There is no Google Chrome, Microsoft Edge or Brave on the host computer." };
    }
    if (name === "open") {
      const checked = validateBrowserUrl(typeof args.url === "string" ? args.url : "");
      if (!checked.ok) return { ok: false, code: "URL_BLOCKED", error: checked.error };
      args = { ...args, url: checked.url };
    }
    const lease = this.#leases.acquire(this.#resource, conversationId);
    if (!lease.ok) {
      return { ok: false, code: "RESOURCE_BUSY", error: `The browser is in use by another conversation (retry in ~${Math.ceil(lease.retryAfterMs / 1000)}s).` };
    }
    return await this.#inUse(async () => {
      try {
        await this.#ensure();
      } catch (error) {
        return { ok: false, code: "BROWSER_UNAVAILABLE", error: error instanceof Error ? error.message : String(error) };
      }
      this.#downloadDir = evidenceDir;
      const restarted = this.#restartedFrom && { previous_urls: this.#restartedFrom };
      this.#restartedFrom = undefined;
      const outcome = await this.#leases.during(this.#resource, conversationId, () => this.#answer(name, args, evidenceDir, restarted !== undefined));
      const downloads = this.#arrived.splice(0);
      return { ...outcome, ...(downloads.length > 0 ? { downloads } : {}), ...(restarted ? { restarted } : {}) };
    });
  }

  /** Starts the browser if needed and brings its window to the front, for the person to sign in to sites. */
  async openForLogin(): Promise<BrowserStatus> {
    return await this.#inUse(async () => {
      const chrome = await this.#ensure();
      this.#downloadDir = join(homedir(), "Downloads");
      if (!(await chrome.show((await this.#tab(undefined)).page))) throw clientError("Couldn’t bring the browser to the front", "无法将浏览器切到前台");
      return this.status();
    });
  }

  /** Quits the browser; its folder with the logins stays. */
  async stop(): Promise<void> {
    this.#leases.forceRelease(this.#resource);
    this.#lastUrls = undefined;
    this.#restartedFrom = undefined;
    await this.#quit();
  }

  /** One a Gooko that crashed left running gets the same time to be used again as after a call, then it quits. */
  async adoptLeft(): Promise<void> {
    if (await this.pid()) await this.#inUse(async () => undefined);
  }

  /** The browser's process, also of one left running by a Gooko that crashed. */
  async pid(): Promise<number | undefined> {
    return this.#chrome?.connected ? this.#chrome.pid : (await runningChrome(this.profileDir))?.pid;
  }

  /** Hides this browser's windows. */
  async hide(): Promise<void> {
    if (process.platform !== "darwin") return;
    const pid = await this.pid();
    if (pid) await hideChrome(pid);
  }

  /** Holds the idle quit off during `work`, and starts it over after. */
  async #inUse<T>(work: () => Promise<T>): Promise<T> {
    this.#busy += 1;
    clearTimeout(this.#idle);
    try {
      return await work();
    } finally {
      this.#busy -= 1;
      if (this.#busy === 0) {
        if (this.#tabs.size > 0) this.#lastUrls = this.#urls();
        this.#idle = setTimeout(() => void this.#quit().catch(() => undefined), this.#options.idleMs ?? IDLE_MS);
        this.#idle.unref();
      }
    }
  }

  async #quit(): Promise<void> {
    clearTimeout(this.#idle);
    this.#quitting ??= (async () => {
      // One that is being started is not left behind.
      await this.#opening?.catch(() => undefined);
      this.#chrome = undefined;
      this.#tabs.clear();
      await quitChrome(this.profileDir);
    })().finally(() => {
      this.#quitting = undefined;
    });
    await this.#quitting;
  }

  #urls(): string[] {
    return [...this.#tabs.values()].map((tab) => tab.page.url()).filter((url) => url && url !== "about:blank");
  }

  /** The running browser, started first when there is none (once at a time). */
  async #ensure(): Promise<ManagedChrome> {
    // One that is quitting still runs for a moment: joined, it would be gone during the call.
    await this.#quitting?.catch(() => undefined);
    if (this.#chrome?.connected) return this.#chrome;
    this.#opening ??= this.#open().finally(() => {
      this.#opening = undefined;
    });
    return await this.#opening;
  }

  async #open(): Promise<ManagedChrome> {
    const before = this.#chrome?.pid;
    this.#tabs.clear();
    this.#current = undefined;
    const chrome = await ManagedChrome.open(this.profileDir, this.#options);
    chrome.context.on("page", (page) => this.#register(page));
    for (const page of chrome.context.pages()) this.#register(page);
    if (chrome.pid !== before) this.#restartedFrom = this.#lastUrls;
    this.#chrome = chrome;
    return chrome;
  }

  #register(page: Page): Tab {
    const known = [...this.#tabs.values()].find((tab) => tab.page === page);
    if (known) return known;
    this.#tabCount += 1;
    const tab: Tab = { id: `t${this.#tabCount}`, page };
    this.#tabs.set(tab.id, tab);
    this.#current ??= tab.id;
    page.setDefaultTimeout(ACTION_MS);
    // Steadier snapshots and clicks; the `motion` tool turns it back.
    void page.emulateMedia({ reducedMotion: "reduce" }).catch(() => undefined);
    page.on("dialog", (dialog) => {
      // Leaving a page with unsaved input is what the agent asked for by leaving it.
      if (dialog.type() === "beforeunload") {
        void dialog.accept().catch(() => undefined);
        return;
      }
      tab.dialog = dialog;
      tab.onDialog?.(dialog);
    });
    // Whoever answered it: the agent, its code, or someone at the Mac.
    page.on("dialogclosed", (dialog) => {
      if (tab.dialog === dialog) tab.dialog = undefined;
    });
    page.on("download", (download) => this.#save(download));
    page.on("close", () => this.#forget(tab));
    page.on("crash", () => {
      tab.crashed = true;
      this.#forget(tab);
      void page.close().catch(() => undefined);
    });
    return tab;
  }

  #forget(tab: Tab): void {
    this.#tabs.delete(tab.id);
    if (this.#current === tab.id) this.#current = [...this.#tabs.keys()].at(-1);
  }

  /** The tab a call acts on: the one asked for, else the current one; a new one when the browser has none left. */
  async #tab(requested: unknown): Promise<Tab> {
    if (typeof requested === "string" && requested) {
      const tab = this.#tabs.get(requested);
      if (!tab)
        throw new BrowserRefusal("TAB_NOT_FOUND", `There is no tab "${requested}" now: it was closed, or it is from before the browser was started again.`);
      this.#current = tab.id;
      return tab;
    }
    const current = this.#current ? this.#tabs.get(this.#current) : undefined;
    if (current) return current;
    const tab = this.#register(await this.#chrome!.newPage());
    this.#current = tab.id;
    return tab;
  }

  async #tabList() {
    return await Promise.all([...this.#tabs.values()].map(async (tab) => ({ ...(await viewOf(tab)), active: tab.id === this.#current })));
  }

  async #answer(name: string, args: Args, dir: string, restarted: boolean): Promise<BrowserCallResult> {
    try {
      if (name === "tabs") {
        await this.#tab(undefined);
        return { ok: true, data: { tabs: await this.#tabList() } };
      }
      if (restarted && PAGE_BOUND.has(name)) {
        throw new BrowserRefusal(
          "BROWSER_RESTARTED",
          "The browser had closed and was started again, so refs and dialogs from before are gone: open the page again.",
        );
      }
      // A tab from before it started again: a read or a navigation goes to the new one.
      const tab = await this.#tab(restarted ? undefined : args.tab);
      if (name === "dialog") return { ok: true, ...(await this.#answerDialog(tab, args)) };
      if (tab.dialog) {
        return {
          ok: false,
          code: "DIALOG_OPEN",
          error: "The page shows a dialog and does nothing until it is answered: use the dialog tool.",
          dialog: dialogView(tab.dialog),
        };
      }
      return { ok: true, ...(await this.#inTime(name, tab, this.#perform(name, tab, args, dir))) };
    } catch (error) {
      if (!this.#chrome?.connected) {
        return {
          ok: false,
          code: "BROWSER_CLOSED",
          error: "The browser closed during this call, so it may or may not have been done. The next call starts it again.",
        };
      }
      const { code, message } = refusal(error);
      return { ok: false, code, error: message, ...(code === "TAB_NOT_FOUND" ? { data: { tabs: await this.#tabList() } } : {}) };
    }
  }

  /** `work`, or a refusal once it has taken too long. The tab is closed then: what hangs in it would go on during later calls. */
  async #inTime(name: string, tab: Tab, work: Promise<Done>): Promise<Done> {
    const ms = this.#options.callMs ?? LONG_CALL_MS[name] ?? CALL_MS;
    const limit = new AbortController();
    try {
      const done = await Promise.race([work, sleep(ms, undefined, { signal: limit.signal }).catch(() => undefined)]);
      if (done) return done;
    } finally {
      limit.abort();
    }
    work.catch(() => undefined);
    this.#forget(tab);
    void tab.page.close().catch(() => undefined);
    throw new BrowserRefusal(
      "PAGE_STUCK",
      `The page did not answer for ${ms / 1_000} s, so its tab was closed. What was done until then stays done. Open the page again.`,
    );
  }

  async #perform(name: string, tab: Tab, args: Args, dir: string): Promise<Done> {
    const { page } = tab;
    switch (name) {
      case "open": {
        const file = this.#nextDownload();
        try {
          const opened = await this.#untilDialog(tab, goTo(page, args.url as string));
          if ("dialog" in opened) return opened;
          if (!opened.done) return { data: { file: await file.saved() } };
        } finally {
          file.cancel();
        }
        return args.snapshot === true ? await this.#read(tab, {}, dir) : { data: await viewOf(tab) };
      }
      case "snapshot":
        return await this.#read(tab, args, dir);
      case "screenshot":
        return await this.#picture(tab, dir, args.clip);
      case "network":
        return { data: { url: page.url(), ...(await network(page, args, dir)) } };
      case "console":
        return { data: { url: page.url(), ...(await consoleOf(page, args)) } };
      case "storage":
        return { data: { url: page.url(), ...(await storage(page, args)) } };
      case "run_code":
        return await this.#code(tab, args, dir);
      case "motion":
        if (args.mode !== "reduce" && args.mode !== "default") throw new BrowserRefusal("INVALID_ARGS", 'motion requires mode: "reduce" | "default".');
        await page.emulateMedia({ reducedMotion: args.mode === "reduce" ? "reduce" : null });
        return {};
      case "download": {
        const file = this.#nextDownload();
        try {
          const clicked = await this.#act(tab, name, () => click(page, args));
          return clicked.dialog ? clicked : { ...clicked, data: { file: await file.saved() } };
        } finally {
          file.cancel();
        }
      }
      default: {
        const actions = { click, type, fill_form: fillForm, wait_for: waitFor, pointer, select, upload };
        return await this.#act(tab, name, () => actions[name as keyof typeof actions](page, args));
      }
    }
  }

  /** What `work` gives, or the dialog the page shows first: until that is answered the work does not end. */
  async #untilDialog<T>(tab: Tab, work: Promise<T>): Promise<{ readonly done: T } | { readonly dialog: DialogView }> {
    const shown = new Promise<{ dialog: DialogView }>((resolve) => {
      tab.onDialog = (dialog) => resolve({ dialog: dialogView(dialog) });
    });
    // Left waiting behind a dialog, it may fail when nobody looks any more.
    work.catch(() => undefined);
    try {
      return await Promise.race([work.then((done) => ({ done })), shown]);
    } finally {
      tab.onDialog = undefined;
    }
  }

  /** An action on the page, then what it brought about: a dialog, or a tab, which the next calls then use. */
  async #act(tab: Tab, name: string, action: () => Promise<unknown>): Promise<Done> {
    const before = new Set(this.#tabs.keys());
    const acted = await this.#untilDialog(
      tab,
      action().catch((error: unknown) => {
        if (tab.crashed) throw new BrowserRefusal("PAGE_CRASHED", "The page crashed, so this may or may not have been done: open it again.");
        // A click that closed its own page did what it was for.
        if (this.#tabs.has(tab.id) || !this.#chrome?.connected) throw error;
      }),
    );
    if ("dialog" in acted) return acted;
    return await this.#after(tab, before, OPENS_TABS.has(name));
  }

  /** What an action left behind it: a dialog, or a tab that was not there `before`. */
  async #after(tab: Tab, before: ReadonlySet<string>, wait = true): Promise<Done> {
    if (wait) await sleep(NEW_TAB_MS);
    if (tab.dialog) return { dialog: dialogView(tab.dialog) };
    const opened = [...this.#tabs.values()].findLast((other) => !before.has(other.id));
    if (!opened) return { data: { url: tab.page.url() } };
    await opened.page.waitForLoadState("domcontentloaded", { timeout: NEW_TAB_LOAD_MS }).catch(() => undefined);
    // One that only carried a download has closed again.
    if (!this.#tabs.has(opened.id)) return { data: { url: tab.page.url() } };
    this.#current = opened.id;
    return { data: { url: tab.page.url() }, new_tab: await viewOf(opened) };
  }

  /** The agent's own code: it may answer the page's dialogs itself, so one it shows does not end the wait for it. */
  async #code(tab: Tab, args: Args, dir: string): Promise<Done> {
    const before = new Set(this.#tabs.keys());
    const { value, output } = await runCode(tab.page, this.#chrome!.port, args, dir);
    const after = await this.#after(tab, before);
    const result = value === undefined ? {} : { result: value.length > 200 ? textOrFile(dir, `result-${Date.now()}.json`, value) : JSON.parse(value) };
    return { ...after, data: { ...(after.data as object | undefined), ...result, ...(output ? { output } : {}) } };
  }

  async #answerDialog(tab: Tab, args: Args): Promise<Done> {
    const { dialog } = tab;
    if (args.action === "inspect") return { data: { dialog: dialog ? dialogView(dialog) : null } };
    if (args.action !== "accept" && args.action !== "dismiss")
      throw new BrowserRefusal("INVALID_ARGS", 'dialog requires action: "inspect" | "accept" | "dismiss".');
    if (!dialog) throw new BrowserRefusal("NO_DIALOG", "The page shows no dialog.");
    tab.dialog = undefined;
    return await this.#act(tab, "dialog", async () => {
      const prompt = typeof args.prompt_text === "string" ? args.prompt_text : undefined;
      // Someone at the Mac may have answered it.
      await (args.action === "accept" ? dialog.accept(prompt) : dialog.dismiss()).catch(() => undefined);
    });
  }

  async #read(tab: Tab, args: Args, dir: string): Promise<Done> {
    const text = (key: string) => (typeof args[key] === "string" && args[key] ? args[key] : undefined);
    const from = text("continuation");
    if (from === undefined) {
      const scopeRef = text("scope_ref");
      const lines = outlineLines(await outlineOf(tab.page), { query: text("query"), scopeRef });
      if (!lines) throw new BrowserRefusal("STALE_REF", `No element has the ref "${scopeRef}" now: snapshot without scope_ref.`);
      tab.outline = lines;
    }
    const part = outlinePart(tab.outline ?? [], Number(from) || 0);
    const data = { ...(await viewOf(tab)), snapshot: part.text, ...(part.next ? { continuation: String(part.next) } : {}) };
    return { data, ...(args.screenshot === true ? await this.#picture(tab, dir) : {}) };
  }

  async #picture(tab: Tab, dir: string, clip?: unknown): Promise<Done> {
    mkdirSync(dir, { recursive: true });
    const imagePath = join(dir, `browser-${Date.now()}-${randomBytes(3).toString("hex")}.jpg`);
    await screenshot(tab.page, imagePath, clipOf(clip));
    return { imagePath, mimeType: "image/jpeg" };
  }

  /** Puts a download where it belongs under its own name; one nobody waits for is told with the next answer. */
  #save(download: Download): void {
    const dir = this.#downloadDir;
    const name = safeFileName(download.suggestedFilename());
    const saved = (async () => {
      const path = newFile(dir, name);
      try {
        await download.saveAs(path);
      } catch (error) {
        rmSync(path, { force: true });
        throw error;
      }
      return { path, bytes: statSync(path).size };
    })();
    if (this.#onDownload) this.#onDownload(saved);
    else void saved.then((file) => this.#arrived.push(file)).catch(() => undefined);
  }

  /** Waits for the next download: made before the action that starts it. */
  #nextDownload() {
    let begun: Promise<DownloadedFile> | undefined;
    const started = new Promise<void>((resolve) => {
      this.#onDownload = (saved) => {
        this.#onDownload = undefined;
        begun = saved;
        saved.catch(() => undefined);
        resolve();
      };
    });
    return {
      cancel: () => {
        this.#onDownload = undefined;
      },
      saved: async (): Promise<DownloadedFile> => {
        await Promise.race([started, sleep(DOWNLOAD_START_MS, undefined, { ref: false })]);
        if (!begun)
          throw new BrowserRefusal(
            "NO_DOWNLOAD",
            `The click went through, but no download started within ${DOWNLOAD_START_MS / 1000} s. Snapshot to see what it did.`,
          );
        const file = await Promise.race([begun, sleep(DOWNLOAD_MS, undefined, { ref: false })]);
        if (file) return file;
        void begun.then((late) => this.#arrived.push(late)).catch(() => undefined);
        throw new BrowserRefusal("DOWNLOAD_RUNNING", "The file is still downloading. A later call says so once it is there (`downloads`).");
      },
    };
  }
}
