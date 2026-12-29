// Goes through the desktop app's pages on the demo's data, in a development build, and fails when one logs an error or
// does not show what it is for. React says only there that two siblings share a key, a hook is called out of order or
// an update loops; the built app is silent about it.
//   pnpm test:pages [--lang zh-CN]
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import type { Page } from "playwright-core";
import { type DemoLanguage, story } from "./story.ts";
import { startDemo, wordsOf } from "./window.ts";

const { values: options } = parseArgs({ options: { lang: { type: "string", default: "en" } } });
const language = options.lang as DemoLanguage;
/** What a page logs just after it is drawn (an effect, an answer of the server) still counts as its own. */
const SETTLE_MS = 400;
const WAIT = { timeout: 15_000 };

interface Failure {
  readonly page: string;
  readonly error: string;
}

async function walk(page: Page, url: string): Promise<{ readonly seen: number; readonly failures: readonly Failure[] }> {
  const words = wordsOf(language);
  const failures: Failure[] = [];
  let seen = 0;
  let at = "start";
  const fail = (error: string) => {
    if (!failures.some((failure) => failure.page === at && failure.error === error)) failures.push({ page: at, error });
  };
  // React's words have their names apart ("the same key, `%s`").
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const [text, ...names] = message.args().map((arg) => String(arg));
    fail(
      (text ?? message.text())
        .replace(/%s/g, () => names.shift() ?? "%s")
        .split("\n")[0]!
        .slice(0, 300),
    );
  });
  page.on("pageerror", (error) => fail(String(error)));
  const visit = async (name: string, go: () => Promise<unknown>) => {
    at = name;
    seen += 1;
    await go().catch((error: unknown) => fail(error instanceof Error ? error.message.split("\n")[0]! : String(error)));
    await sleep(SETTLE_MS);
  };
  const button = (name: string) => page.getByRole("button", { name, exact: true });

  // Again from the start, now that somebody listens.
  await visit("start", async () => {
    await page.reload();
    await page.locator("[data-main-assistant]").waitFor(WAIT);
  });
  const conversations = await page
    .locator("button[data-conversation-id]")
    .evaluateAll((rows) => rows.map((row) => ({ id: (row as HTMLElement).dataset.conversationId!, name: row.textContent!.trim().slice(0, 24) })));
  // Fewer would go unnoticed: a selector that finds nothing passes every page it does not open.
  const expected = 1 + story(language).assistants.length + story(language).sessions.length;
  if (conversations.length < expected / 2) fail(`the sidebar lists ${conversations.length} conversations of ${expected}`);
  for (const { id, name } of conversations) {
    await visit(`conversation ${name}`, async () => {
      await page.locator(`button[data-conversation-id="${id}"]`).click(WAIT);
      await page.locator(`button[data-conversation-id="${id}"][aria-current="page"]`).waitFor(WAIT);
      await page.locator("[data-chat-scroll] article").first().waitFor(WAIT);
    });
  }
  await visit("inbox", async () => {
    await button(words["nav.inbox"]!).click(WAIT);
    await page.locator("[data-inbox-row]").first().waitFor(WAIT);
  });
  await visit("settings", async () => {
    await button(words["nav.settings"]!).click(WAIT);
    await page.getByRole("heading", { level: 1, name: words["settings.general"]!, exact: true }).waitFor(WAIT);
  });
  const settings = page.getByRole("navigation", { name: words["settings.title"]!, exact: true }).locator("button");
  const sections = (await settings.allTextContents()).slice(1);
  if (sections.length < 10) fail(`the settings list ${sections.length} pages`);
  for (const [index, name] of sections.entries()) {
    await visit(`settings: ${name}`, async () => {
      const row = settings.nth(index + 1);
      await row.click(WAIT);
      await page.locator('nav button[aria-current="page"]', { hasText: name }).waitFor(WAIT);
      // By its name: the page before it and the conversation behind the settings have a heading too.
      await page.getByRole("heading", { level: 1, name, exact: true }).waitFor(WAIT);
    });
  }
  await visit("design system", async () => {
    await page.goto(`${url}/design-system.html`);
    await page.locator("[id=Receipts] button").first().waitFor(WAIT);
  });
  return { seen, failures };
}

let failed = true;
try {
  const demo = await startDemo(language);
  try {
    const { seen, failures } = await walk(demo.page, demo.url);
    for (const { page: name, error } of failures) console.error(`✗ ${name}: ${error}`);
    console.log(failures.length ? `${failures.length} errors on ${seen} pages` : `✓ ${seen} pages, no errors`);
    failed = failures.length > 0;
  } finally {
    await demo.stop();
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
}
process.exit(failed ? 1 : 0);
