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
import { countTurns } from "./drawn.ts";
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

  const turns = await countTurns(page);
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
  // Each thing stored, and each change in the lists of conversations and tasks, drew every turn on the page again: a long
  // conversation stuttered while it, or any task beside it, was at work.
  await visit("turns that are over while another goes on", async () => {
    await page.locator("[data-main-assistant]").click(WAIT);
    const over = page.locator("[data-chat-scroll] [data-turn-head]");
    await over.first().waitFor(WAIT);
    const replies = page.locator("[data-chat-scroll] article");
    await sleep(SETTLE_MS);
    await turns.reset();
    await page.locator("[data-composer] [role=textbox]").click(WAIT);
    await page.keyboard.type("hello");
    await page.keyboard.press("Enter");
    await replies
      .filter({ hasText: story(language).canned })
      .last()
      .waitFor(WAIT);
    await sleep(1000);
    // It has no id of its own before its message is stored.
    const drawn = new Set((await turns.drawn()).filter(Boolean));
    if (drawn.size === 0) throw new Error("no turn was drawn: nothing is counted");
    // The new one, and the one before it, which is no longer the last.
    if (drawn.size > 2) throw new Error(`turns that are over were drawn again: ${[...drawn].join(", ")}`);
  });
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
  const demo = (command: string) => askDemo(dirname(folder), basename(folder), command);
  const settingsNav = page.getByRole("navigation", { name: words["settings.title"]!, exact: true }).locator("button");
  const leaveSettings = () => settingsNav.first().click(WAIT);
  /** To Settings and back while `card` is open, with what happens `meanwhile`. */
  const pastSettings = async (card: Locator, meanwhile: () => Promise<unknown> = async () => {}) => {
    // By a script, as the app's menu does it: a dialog may lie over the button.
    await page.locator("[data-shot=nav-settings]").evaluate((button: HTMLElement) => button.click());
    await card.waitFor({ state: "hidden", ...WAIT });
    try {
      await meanwhile();
    } finally {
      await leaveSettings();
    }
    await card.waitFor(WAIT);
    await sleep(SETTLE_MS);
  };
  const secretCard = (index: number) => {
    const asked = SCENES.secrets!((en, zh) => (language === "zh-CN" ? zh : en)).sessions![0]!.answers![0]!.blocks[index]!;
    const card = page.getByRole("region", { name: "input" in asked ? String(asked.input.label) : "", exact: true });
    return {
      card,
      value: card.locator("input[type=password]"),
      keep: card.getByRole("checkbox", { name: words["secrets.scopePermanent"]!, exact: true }),
      authorize: card.getByRole("button", { name: words["secrets.authorizeExisting"]!, exact: true }),
    };
  };
  const secret = secretCard(0);
  // A key is often looked up in Settings: what stands on the card is still there on the way back.
  await visit("secret filled in halfway, then Settings", async () => {
    await page.locator('button[data-conversation-id="scene-secrets"]').click(WAIT);
    await secret.value.fill("half", WAIT);
    await secret.keep.click(WAIT);
    await pastSettings(secret.card);
    if ((await secret.value.inputValue()) !== "half") throw new Error("what was filled in is gone");
    if (!(await secret.keep.isChecked())) throw new Error("the box is no longer ticked");
  });
  await visit("secret refused while Settings are open", async () => {
    // More than the server takes.
    const tooLarge = "x".repeat(64 * 1024 + 1);
    await secret.value.fill(tooLarge, WAIT);
    await demo("pause");
    try {
      await secret.authorize.click(WAIT);
      await pastSettings(secret.card, async () => {
        await demo("resume");
        await page.locator("section [role=alert]").waitFor({ state: "attached", ...WAIT });
      });
    } finally {
      await demo("resume");
    }
    await secret.card.getByRole("alert").waitFor(WAIT);
    if (await secret.authorize.isDisabled()) throw new Error("the card is still sending");
    if ((await secret.value.inputValue()) !== tooLarge) throw new Error("what was filled in is gone");
  });
  await visit("secret taken, and the next one asked for", async () => {
    await secret.value.fill("not-a-real-key", WAIT);
    if (!(await secret.keep.isChecked())) await secret.keep.click(WAIT);
    await secret.authorize.click(WAIT);
    const next = secretCard(1);
    await next.value.waitFor(WAIT);
    await secret.card.waitFor({ state: "detached", ...WAIT });
    if (await next.value.inputValue()) throw new Error("the key of the one before stands in the next card");
    if (await next.keep.isChecked()) throw new Error("the next one would be kept because the one before was");
    await next.value.fill("not-a-real-key", WAIT);
    await next.card.getByRole("button", { name: words["common.cancel"]!, exact: true }).click(WAIT);
    await next.card.waitFor({ state: "detached", ...WAIT });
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
          return await demo("next");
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
  const sections = (await settingsNav.allTextContents()).slice(1);
  if (sections.length < 10) fail(`the settings list ${sections.length} pages`);
  for (const [index, name] of sections.entries()) {
    await visit(`settings: ${name}`, async () => {
      const row = settingsNav.nth(index + 1);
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
      await settingsNav.filter({ hasText: words[section]! }).first().click(WAIT);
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
  const question = page.getByRole("alertdialog");
  const answer = async (key: "settings.unsavedStay" | "settings.unsavedDiscard") => {
    await question.getByRole("button", { name: words[key]!, exact: true }).click(WAIT);
    await question.waitFor({ state: "detached", ...WAIT });
  };
  const field = (key: string) => page.getByRole("textbox", { name: words[key]!, exact: true });
  const section = (key: string) => settingsNav.filter({ hasText: words[key]! }).first();
  // It was gone without a word, whichever way the page was left.
  await visit("project's settings left with something unsaved", async () => {
    const { title } = story(language).projects[0]!;
    const heading = page.getByRole("heading", { level: 1, name: title, exact: true });
    const openProject = async () => {
      await section("settings.projects").click(WAIT);
      await page.locator("main").getByRole("button", { name: title }).last().click(WAIT);
      await heading.waitFor(WAIT);
      const advanced = button(words["project.advanced"]!);
      if ((await advanced.getAttribute("aria-expanded")) !== "true") await advanced.click(WAIT);
    };
    const written = [field("project.instructions"), field("project.envKeyLabel").last(), field("project.setup"), field("project.startScript")];
    const ways: Readonly<Record<string, () => Promise<unknown>>> = {
      "another page of Settings": () => settingsNav.nth(1).click(WAIT),
      "the list of projects": () => page.locator("main").getByRole("button", { name: words["settings.projects"]!, exact: true }).click(WAIT),
      "the way out of Settings": leaveSettings,
      Escape: () => page.keyboard.press("Escape"),
      "the page before": () => page.keyboard.press("ControlOrMeta+["),
      "a conversation": async () => {
        const task = story(language).sessions[0]!.title;
        await page.keyboard.press("ControlOrMeta+k");
        await page.keyboard.type(task);
        await page
          .getByRole("option", { selected: true })
          .filter({ hasText: task })
          .filter({ hasNotText: words["search.createTask"]!.replace("{query}", task) })
          .waitFor(WAIT);
        await page.keyboard.press("Enter");
      },
    };
    await openProject();
    await section("settings.general").click(WAIT);
    await heading.waitFor({ state: "detached", ...WAIT });
    if (await question.isVisible()) throw new Error("it asks with nothing changed");
    await openProject();
    await button(words["project.envAdd"]!).click(WAIT);
    for (const one of written) await one.fill("UNSAVED", WAIT);
    await written.at(-1)!.blur();
    for (const [way, go] of Object.entries(ways)) {
      await go();
      await question.waitFor(WAIT).catch(() => {
        throw new Error(`${way} asks nothing`);
      });
      await answer("settings.unsavedStay");
      for (const one of written) if ((await one.inputValue(WAIT)) !== "UNSAVED") throw new Error(`what was written is gone after ${way}`);
    }
    // The app's own question says to stay (apps/desktop/scripts/hidden-window.cjs). Playwright hears of it too.
    const closing = page.waitForEvent("dialog", WAIT);
    void page.close({ runBeforeUnload: true });
    await (await closing).dismiss().catch(() => undefined);
    await sleep(SETTLE_MS);
    await section("settings.general").click(WAIT);
    await answer("settings.unsavedDiscard");
    await heading.waitFor({ state: "detached", ...WAIT });
    await openProject();
    for (const one of [written[0]!, written[2]!, written[3]!]) if ((await one.inputValue(WAIT)) === "UNSAVED") throw new Error("what was discarded is there");
  });
  await visit("a skill's form closed with something unsaved", async () => {
    await section("settings.skills").click(WAIT);
    await button(words["skills.add"]!).first().click(WAIT);
    const dialog = page.getByRole("dialog");
    const name = dialog.getByRole("textbox").first();
    await name.fill("half", WAIT);
    await page.keyboard.press("Escape");
    await answer("settings.unsavedStay");
    if ((await name.inputValue(WAIT)) !== "half") throw new Error("what was written is gone");
    await page.keyboard.press("Escape");
    await answer("settings.unsavedDiscard");
    await dialog.waitFor({ state: "detached", ...WAIT });
  });
  // It saves when the cursor leaves it: taken off the page with the cursor in it, it was not told.
  await visit("profile left with the cursor in it", async () => {
    const about = field("settings.contextSection");
    await section("settings.personalization").click(WAIT);
    await about.fill("Lives by the sea", WAIT);
    await page.keyboard.press("ControlOrMeta+[");
    await about.waitFor({ state: "detached", ...WAIT });
    await section("settings.personalization").click(WAIT);
    await sleep(SETTLE_MS);
    if ((await about.inputValue(WAIT)) !== "Lives by the sea") throw new Error("what was written is gone");
  });
  // The last one that needs the server. Left busy, the dialog could not even be cancelled.
  await visit("delete refused while Settings are open", async () => {
    await leaveSettings();
    const { name } = story(language).assistants[0]!;
    await page.locator("[data-reorder-row][data-conversation-id]").filter({ hasText: name }).click(WAIT);
    const more = page.locator("aside").getByRole("button", { name: words["session.more"]!, exact: true });
    const details = button(words["session.details"]!);
    await details.waitFor(WAIT);
    if ((await details.getAttribute("aria-pressed")) !== "true") await details.click(WAIT);
    await more.click(WAIT);
    await page.getByRole("menuitem", { name: words["assistants.delete"]!, exact: true }).click(WAIT);
    const dialog = page.getByRole("alertdialog");
    const confirm = dialog.getByRole("button", { name: words["assistants.deleteConfirm"]!, exact: true });
    await confirm.waitFor(WAIT);
    await demo("pause");
    try {
      await confirm.click(WAIT);
      await pastSettings(dialog, async () => {
        await demo("down");
        await page.locator("[role=alertdialog] [role=alert]").waitFor({ state: "attached", ...WAIT });
      });
    } finally {
      // Ends it also where this stopped before: nothing after it needs the server.
      await demo("down").catch(() => undefined);
    }
    await dialog.getByRole("alert").waitFor(WAIT);
    await dialog.getByRole("button", { name: words["common.cancel"]!, exact: true }).click(WAIT);
    await dialog.waitFor({ state: "detached", ...WAIT });
  });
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
    const demo = await startDemo(language, "jobs", "secrets");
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
