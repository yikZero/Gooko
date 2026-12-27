// `node src/browser-code-worker.ts`: runs the Playwright code of one `run_code` call (src/browser-code.ts), which it is
// sent as a message, on the browser that listens on a port, and sends back what the code returned.
import { type BrowserContext, chromium, type Page } from "playwright-core";
import { JOIN } from "./browser-join.ts";

export interface CodeTask {
  readonly port: number;
  /** The tab, as Chrome names it to every program that joins it. */
  readonly target: string;
  readonly code: string;
}

export interface CodeResult {
  /** JSON. */
  readonly value?: string;
  readonly error?: string;
}

const NAMES = ["page", "context", "browser"] as const;
/** Less than the shortest usual limit of a call, so that what the code waited for in vain is said. */
const ACTION_MS = 10_000;

const AsyncFunction = (async () => undefined).constructor as new (...parts: string[]) => (...values: unknown[]) => Promise<unknown>;

/** The code as an expression (also a whole `async (page) => {…}`), or else as the body of a function. */
function compiled(code: string) {
  try {
    return new AsyncFunction(...NAMES, `return (${code.trim().replace(/;$/, "")}\n)`);
  } catch {
    return new AsyncFunction(...NAMES, code);
  }
}

async function pageOf(context: BrowserContext, target: string): Promise<Page> {
  for (const page of context.pages()) {
    const cdp = await context.newCDPSession(page);
    const { targetInfo } = await cdp.send("Target.getTargetInfo");
    await cdp.detach();
    if (targetInfo.targetId === target) return page;
  }
  throw new Error("the tab was closed");
}

async function run({ port, target, code }: CodeTask): Promise<CodeResult> {
  const work = compiled(code);
  // Gooko's own connection says where downloads go and how media is emulated.
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { ...JOIN, noDefaults: true });
  const context = browser.contexts()[0]!;
  // With nobody listening Playwright dismisses a dialog: it is the code's to answer, or the agent's after it.
  context.on("dialog", () => undefined);
  context.setDefaultTimeout(ACTION_MS);
  const page = await pageOf(context, target);
  const returned = await work(page, context, browser);
  const value = typeof returned === "function" ? await returned(page, context, browser) : returned;
  return value === undefined ? {} : { value: JSON.stringify(value) ?? String(value) };
}

process.once("message", async (task: CodeTask) => {
  const result = await run(task).catch((error: unknown): CodeResult => ({ error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) }));
  process.send!(result, () => process.exit(0));
});
