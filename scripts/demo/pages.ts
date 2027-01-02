// Goes through the desktop app's pages on the demo's data, in a development build, and fails when one logs an error or
// does not show what it is for. React says only there that two siblings share a key, a hook is called out of order or
// an update loops; the built app is silent about it.
//   pnpm test:pages [--lang zh-CN]
//   pnpm test:pages --shots <dir>    # also a picture of each in light and dark; in English and Chinese without --lang
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import type { Locator } from "playwright-core";
import { askDemo } from "./control.ts";
import { SCENES } from "./scenes.ts";
import { demoPlaces } from "./seed.ts";
import { type DemoLanguage, type DemoSession, story } from "./story.ts";
import { type RunningDemo, startDemo, wordsOf } from "./window.ts";

const { values: options } = parseArgs({ options: { lang: { type: "string" }, shots: { type: "string" } } });
const languages = (options.lang ? [options.lang] : options.shots ? ["en", "zh-CN"] : ["en"]) as DemoLanguage[];
/** What a page logs just after it is drawn (an effect, an answer of the server) still counts as its own. */
const SETTLE_MS = 400;
const WAIT = { timeout: 15_000 };

interface Failure {
  readonly page: string;
  readonly error: string;
}

async function walk({ page, url, folder }: RunningDemo, language: DemoLanguage): Promise<{ readonly seen: number; readonly failures: readonly Failure[] }> {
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
  const shoot = async (dir: string) => {
    const name = `${String(seen).padStart(2, "0")}-${at.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-")}`;
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await page
        .locator("[data-diagram-pending]")
        .first()
        .waitFor({ state: "detached", ...WAIT });
      await sleep(SETTLE_MS);
      await page.screenshot({ path: join(dir, `${name}-${colorScheme}-${language}.png`) });
    }
  };
  // Chinese has no italics, and what the system slants instead is hard to read: only emphasis somebody wrote, a formula,
  // and Git's own lines in a diff may have them.
  const noItalics = async () => {
    const slanted = await page.evaluate(
      () =>
        [...document.querySelectorAll("body *")].find(
          (el) =>
            [...el.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.nodeValue?.trim()) &&
            getComputedStyle(el).fontStyle !== "normal" &&
            !el.closest("em, i, pre, code, .katex, [data-diff]"),
        )?.textContent,
    );
    if (slanted) throw new Error(`words of the interface in italics: ${slanted.slice(0, 80)}`);
  };
  /** `picture`: not of a page that another visit shows too, nor of the design page, longer than the window. */
  const visit = async (name: string, go: () => Promise<unknown>, { picture = true } = {}) => {
    at = name;
    seen += 1;
    try {
      await go();
      await sleep(SETTLE_MS);
      await noItalics();
      if (options.shots && picture) await shoot(options.shots);
    } catch (error) {
      fail(error instanceof Error ? error.message.split("\n")[0]! : String(error));
    }
  };
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  /** The header's button over the background work, while it says that `count` run. */
  const background = (count: number) =>
    button(count === 1 ? words["chat.runningJobsActiveOne"]! : words["chat.runningJobsActive"]!.replace("{count}", String(count)));

  // Again from the start, now that somebody listens.
  const start = async () => {
    await page.reload();
    await page.locator("[data-main-assistant]").waitFor(WAIT);
  };
  await visit("start", start, { picture: false });
  const conversations = await page.locator("button[data-conversation-id]").evaluateAll((rows) =>
    rows.map((row) => ({
      id: (row as HTMLElement).dataset.conversationId!,
      // biome-ignore lint/performance/useDomNodeTextContent: a line each for an assistant's name, time and last words
      name: (row as HTMLElement).innerText.split("\n").find((line) => line.trim().length > 1)!,
    })),
  );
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
  // Beside the link instead of under its middle, a tip seems to belong to the words next to it.
  await visit("tip of a link", async () => {
    const changelog = story(language).sessions.find((session) => session.id.startsWith("changelog"))!;
    await page.locator(`button[data-conversation-id="${changelog.id}"]`).click(WAIT);
    const link = page.locator("[data-chat-scroll] article [role=link]").filter({ hasText: ".md" });
    await link.hover(WAIT);
    const tip = page.locator("[data-base-ui-portal] > [data-side][data-open]").filter({ hasText: (await link.innerText()).trim() });
    await tip.waitFor(WAIT);
    await sleep(SETTLE_MS);
    const [over, under] = [(await link.boundingBox())!, (await tip.boundingBox())!];
    const off = under.x + under.width / 2 - (over.x + over.width / 2);
    if (Math.abs(off) > 1) throw new Error(`the tip stands ${off.toFixed(1)} px beside the middle of its link`);
  });
  // The end of a path says which file or folder it is: cut there, two logs look the same. Selected, it is still the whole.
  await visit("long paths", async () => {
    const working = story(language).sessions.find((session) => session.runs)!;
    await page.locator(`button[data-conversation-id="${working.id}"]`).click(WAIT);
    const endInView = async (path: Locator, whole: RegExp) => {
      await path.waitFor(WAIT);
      const { hidden, selected } = await path.evaluate((el) => {
        const words = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let last = words.nextNode() as Text;
        for (let next = words.nextNode(); next; next = words.nextNode()) last = next as Text;
        const end = document.createRange();
        end.setStart(last, last.data.length - 1);
        end.setEnd(last, last.data.length);
        const hidden = end.getBoundingClientRect().right - el.getBoundingClientRect().right;
        const selection = getSelection()!;
        selection.selectAllChildren(el);
        const selected = selection.toString();
        selection.removeAllRanges();
        return { hidden, selected };
      });
      if (hidden > 0.5) throw new Error(`the end of ${selected} is cut`);
      if (!whole.test(selected)) throw new Error(`selected, the path is ${JSON.stringify(selected)}`);
      // Over the name; `hover` waits until what the path is in has opened and stands still.
      const { width, height } = (await path.boundingBox())!;
      await path.hover({ position: { x: width - 12, y: height / 2 }, ...WAIT });
      await page
        .locator("[data-base-ui-portal] [data-open]")
        .filter({ hasText: /^\/.*\/[^/]+$/ })
        .first()
        .waitFor(WAIT);
      await page.mouse.move(0, 0);
    };
    await page.getByRole("tab", { name: words["session.tabBranch"]!, exact: true }).click(WAIT);
    await endInView(page.getByText(new RegExp(`^~/.*/${working.id}$`)), new RegExp(`^~/\\S+/${working.id}$`));
    await background(1).click(WAIT);
    await endInView(page.getByText(/^\/.*\/job_\w+\.log$/), /^\/\S+\/job_\w+\.log$/);
    await page.keyboard.press("Escape");
  });
  // The server lets go of the message as it comes back: were the composition written over it, it would be nowhere.
  await visit("queued message taken back while an input method composes", async () => {
    const working = story(language).sessions.find((session) => session.runs)!;
    await page.locator(`button[data-conversation-id="${working.id}"]`).click(WAIT);
    const box = page.locator("[data-composer] [role=textbox]");
    await box.click(WAIT);
    await page.keyboard.type("queued");
    await page.keyboard.press("ControlOrMeta+Enter");
    const edit = page.getByRole("region", { name: words["queue.regionLabel"]!, exact: true }).getByRole("button", { name: words["queue.edit"]!, exact: true });
    await edit.waitFor(WAIT);
    await box.click(WAIT);
    await page.keyboard.type("draft ");
    const input = await page.context().newCDPSession(page);
    await input.send("Input.imeSetComposition", { text: "zhong", selectionStart: 5, selectionEnd: 5 });
    // Not with the mouse, which would end the composition.
    await edit.dispatchEvent("click");
    await box.getByText("queued", { exact: true }).waitFor(WAIT);
    await input.send("Input.insertText", { text: "中" });
    await box.getByText("draft 中", { exact: true }).waitFor(WAIT);
    if (!(await box.innerText()).includes("queued")) throw new Error("the message is gone");
    await box.press("ControlOrMeta+a");
    await box.press("Backspace");
  });
  // The conversation stays behind Settings with its effects cleaned up: taken for its end, it was said to send for good.
  await visit("message that arrives while Settings are open", async () => {
    const changelog = story(language).sessions.find((session) => session.id.startsWith("changelog"))!;
    await page.locator(`button[data-conversation-id="${changelog.id}"]`).click(WAIT);
    const box = page.locator("[data-composer] [role=textbox]");
    await box.click(WAIT);
    await page.keyboard.type("meanwhile");
    // In one go, as the answer may come at any moment after the message went.
    const send = page.locator("[data-composer]").getByRole("button", { name: words["composer.send"]!, exact: true });
    await send.and(page.locator(":enabled")).waitFor(WAIT);
    await send.evaluate((button: HTMLElement) => {
      button.click();
      document.querySelector<HTMLElement>("[data-shot=nav-settings]")!.click();
    });
    await box.waitFor({ state: "hidden", ...WAIT });
    await page.locator(`button[data-conversation-id="${changelog.id}"]`).waitFor({ state: "hidden", ...WAIT });
    // Nothing behind Settings is drawn: the server's own database says when it was replied to, and so answered.
    const data = new DatabaseSync(join(demoPlaces(folder).home, "server", "app.sqlite"), { readOnly: true });
    try {
      const replies = data.prepare("SELECT 1 FROM entries WHERE conversation_id = ? AND role = 'assistant' AND instr(entry, ?) > 0");
      const end = Date.now() + WAIT.timeout;
      while (!replies.get(changelog.id, story(language).canned)) {
        if (Date.now() > end) throw new Error("the message got no reply");
        await sleep(100);
      }
    } finally {
      data.close();
    }
    await page.keyboard.press("Escape");
    await box.click(WAIT);
    await page.keyboard.type("next");
    await send.and(page.locator(":enabled")).waitFor(WAIT);
    await box.press("ControlOrMeta+a");
    await box.press("Backspace");
  });
  // Commands follow one another all day: were the header to make room for each, a press would land beside what it was
  // meant for.
  const places = (parts: Readonly<Record<string, Locator>>) =>
    Promise.all(Object.entries(parts).map(async ([part, el]) => [part, (await el.boundingBox(WAIT))!] as const));
  /** That these stand where they did `before`, those of them that were there. */
  const stand = async (when: string, parts: Readonly<Record<string, Locator>>, before: Awaited<ReturnType<typeof places>>) => {
    await sleep(SETTLE_MS);
    for (const [part, now] of await places(parts)) {
      const was = before.find(([name]) => name === part)![1];
      // The list grows and shrinks with what is in it.
      const moved = [now.x - was.x, now.y - was.y, part === "the list" ? 0 : now.width - was.width];
      if (moved.some((by) => Math.abs(by) > 0.5)) throw new Error(`${when}, ${part} moved (x, y, width): ${moved.map((by) => by.toFixed(1)).join(", ")}`);
    }
  };
  const header = (title: string) => ({
    "the title": page.getByRole("heading", { level: 1, name: title, exact: true }),
    search: button(words["history.title"]!),
    "the menu": page.locator("header").getByRole("button", { name: words["session.more"]!, exact: true }),
  });
  const ended = button(words["chat.jobsEnded"]!);
  const inFolder = (session: DemoSession, ...path: string[]) => join(demoPlaces(folder).home, "worktrees", session.project!, session.id, ...path);
  await visit("background work comes and goes", async () => {
    const scene = SCENES.jobs!((en, zh) => (language === "zh-CN" ? zh : en)).sessions![0]!;
    /** The model gives its next answer, as soon as it is asked for one. */
    const next = async () => {
      for (const deadline = Date.now() + WAIT.timeout; ; await sleep(100)) {
        try {
          return await askDemo(dirname(folder), basename(folder), "next");
        } catch (error) {
          if (Date.now() > deadline) throw error;
        }
      }
    };
    await page.locator(`button[data-conversation-id="${scene.id}"]`).click(WAIT);
    const around = header(scene.title);
    await around["the title"].waitFor(WAIT);
    await sleep(SETTLE_MS);
    const before = await places(around);
    await next();
    await background(1).waitFor(WAIT);
    await stand("with a command begun", around, before);
    const withOne = [...before, ...(await places({ "the button": background(1) }))];
    await next();
    await background(2).waitFor(WAIT);
    await stand("with a second one", { ...around, "the button": background(2) }, withOne);
    writeFileSync(inFolder(scene, ".first"), "");
    await background(1).waitFor(WAIT);
    await stand("with one of two ended", { ...around, "the button": background(1) }, withOne);
    writeFileSync(inFolder(scene, ".second"), "");
    // The turn goes on, and the header is not to speak of work that is over.
    await background(1).waitFor({ state: "hidden", ...WAIT });
    await stand("with none left", around, before);
    for (const left of [background(0), ended]) if (await left.isVisible()) throw new Error("the button is there with nothing running");
    await next();
  });
  await visit("background work ends while its list is open", async () => {
    const working = story(language).sessions.find((session) => session.runs)!;
    await page.locator(`button[data-conversation-id="${working.id}"]`).click(WAIT);
    const around = header(working.title);
    const list = page.locator("[data-menu]").filter({ hasText: story(language).working.job });
    await background(1).click(WAIT);
    await list.waitFor(WAIT);
    await sleep(SETTLE_MS);
    const before = await places({ ...around, "the button": background(1), "the list": list });

    writeFileSync(inFolder(working, "src", "prepared.ts"), "export {};\n");
    // As the window does when one comes back to it: that is when it asks for the changes of a task at work.
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.locator("header").getByText("+1", { exact: true }).waitFor(WAIT);
    await stand("with files changed", { ...around, "the button": background(1), "the list": list }, before);

    await list.getByRole("button", { name: words["composer.stop"]!, exact: true }).click(WAIT);
    await ended.waitFor(WAIT);
    await stand("with the last command ended", { ...around, "the button": ended, "the list": list }, before);

    await page.keyboard.press("Escape");
    await ended.waitFor({ state: "hidden", ...WAIT });
    await stand("with the list closed", around, before);
  });
  // By the time it is let go of, the row has slid under the pointer: were it not taken there, the drop would be called off.
  await visit("assistant dragged to the end", async () => {
    const rows = page.locator("[data-reorder-row][data-conversation-id]");
    const first = rows.first();
    const id = await first.getAttribute("data-conversation-id");
    const from = (await first.boundingBox())!;
    const to = (await rows.last().boundingBox())!;
    await page.mouse.move(from.x + 24, from.y + 24);
    await page.mouse.down();
    await page.mouse.move(to.x + 60, to.y + to.height - 8, { steps: 10 });
    await sleep(SETTLE_MS);
    await page.mouse.up();
    await sleep(SETTLE_MS);
    if ((await rows.last().getAttribute("data-conversation-id")) !== id) throw new Error("it is not the last");
  });
  await visit("new task", async () => {
    await page.keyboard.press("ControlOrMeta+n");
    await page.getByRole("dialog").waitFor(WAIT);
  });
  // Enter takes the project found, not what the menu offers beside them; the one that ends a composition takes none.
  await visit("project of a new task found by its name", async () => {
    const [, wanted] = story(language).projects;
    const pill = (name: string) => page.getByRole("dialog").getByRole("button", { name, exact: true });
    const menu = page.locator("[data-menu]");
    await pill(words["new.project"]!)
      .or(pill(story(language).projects[0]!.title))
      .click(WAIT);
    const search = menu.getByLabel(words["new.searchProjects"]!, { exact: true });
    // It takes the focus a frame after it is there; until then the keys are the button's.
    await search.and(page.locator(":focus")).waitFor(WAIT);
    const input = await page.context().newCDPSession(page);
    await input.send("Input.imeSetComposition", { text: wanted!.title, selectionStart: 1, selectionEnd: 1 });
    await input.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 229 });
    await sleep(SETTLE_MS);
    if (!(await search.isVisible())) throw new Error("the Enter of an input method picked a project");
    await input.send("Input.insertText", { text: wanted!.title });
    await menu.getByRole("menuitemradio").filter({ hasText: wanted!.title }).and(menu.locator("[data-highlighted]")).waitFor(WAIT);
    await page.keyboard.press("ArrowDown");
    if (!(await search.evaluate((field) => field === document.activeElement))) throw new Error("the arrow key took the focus from the search");
    await page.keyboard.press("Enter");
    await menu.waitFor({ state: "hidden", ...WAIT });
    await pill(wanted!.title).waitFor(WAIT);
  });
  await page.keyboard.press("Escape");
  await visit("inbox", async () => {
    await button(words["nav.inbox"]!).click(WAIT);
    await page.locator("[data-inbox-row]").first().waitFor(WAIT);
  });
  const openSettings = async () => {
    await button(words["nav.settings"]!).click(WAIT);
    await page.getByRole("heading", { level: 1, name: words["settings.general"]!, exact: true }).waitFor(WAIT);
  };
  await visit("settings", openSettings, { picture: false });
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
  // A gray button would not say what is missing.
  const forms = [
    { section: "settings.secrets", open: ["secrets.addButton"], missing: 2 },
    { section: "settings.mcp", open: ["mcp.add", "mcp.modeForm"], missing: 2 },
    { section: "settings.routines", open: ["routines.add"], missing: 2 },
  ];
  for (const { section, open, missing } of forms) {
    await visit(`save with nothing filled in: ${words[section]}`, async () => {
      await settings.filter({ hasText: words[section]! }).first().click(WAIT);
      for (const key of open) await button(words[key]!).first().click(WAIT);
      const dialog = page.getByRole("dialog");
      const save = dialog.getByRole("button", { name: words["settings.save"]!, exact: true });
      await save.waitFor(WAIT);
      // Past the way it opens.
      await sleep(SETTLE_MS);
      const before = (await save.boundingBox())!;
      await save.click(WAIT);
      const alerts = dialog.getByRole("alert");
      for (let left = missing; left > 0; left -= 1) {
        await alerts.nth(left - 1).waitFor(WAIT);
        if ((await alerts.count()) !== left) throw new Error(`${await alerts.count()} fields say they are empty, not ${left}`);
        const said = await page.evaluate(() => {
          const ids = document.activeElement?.getAttribute("aria-describedby")?.split(" ") ?? [];
          return ids.some((id) => document.getElementById(id)?.role === "alert");
        });
        if (!said) throw new Error("the focus is not in the field that says it is empty");
        const { x, y } = (await save.boundingBox())!;
        if (Math.abs(x - before.x) + Math.abs(y - before.y) > 0.5) throw new Error(`Save moved by ${x - before.x}, ${y - before.y} px`);
        await page.keyboard.type("x");
        await alerts.nth(left - 1).waitFor({ state: "detached", ...WAIT });
        // What is left is where the next press leads. The last one would save.
        if (left > 1) await save.click(WAIT);
      }
      await dialog.getByRole("button", { name: words["common.cancel"]!, exact: true }).click(WAIT);
      await dialog.waitFor({ state: "detached", ...WAIT });
    });
  }
  const designSystem = async () => {
    await page.goto(`${url}/design-system.html`);
    await page.locator("[id=Receipts] button").first().waitFor(WAIT);
  };
  await visit("design system", designSystem, { picture: false });
  await visit("a turn that thinks", async () => {
    const sample = page.locator("[id=Conversation]");
    await sample.getByText("Thinking", { exact: true }).click(WAIT);
    const turn = sample.locator("article").last();
    // The one still coming in, under the line that says it thinks, which opens on the steps before it too; and the one
    // before, in the step it led to.
    const closed = turn.locator("[data-step-line][aria-expanded=false]");
    await closed.last().click(WAIT);
    await turn.getByText("行高带小数", { exact: false }).waitFor(WAIT);
    await closed.last().click(WAIT);
    await turn.getByText("先弄清是哪一行在动", { exact: false }).waitFor(WAIT);
  });
  return { seen, failures };
}

let failed = false;
if (options.shots) mkdirSync(options.shots, { recursive: true });
// One after the other: in a new checkout the first start downloads Electron, which two at once would write over each other.
for (const language of languages) {
  try {
    const demo = await startDemo(language, "jobs");
    try {
      const { seen, failures } = await walk(demo, language);
      for (const { page: name, error } of failures) console.error(`✗ ${name}: ${error}`);
      console.log(failures.length ? `${failures.length} errors on ${seen} pages (${language})` : `✓ ${seen} pages, no errors (${language})`);
      failed ||= failures.length > 0;
    } finally {
      await demo.stop();
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    failed = true;
  }
}
process.exit(failed ? 1 : 0);
