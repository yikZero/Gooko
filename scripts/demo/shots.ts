// Pictures of the desktop app for a look at them all: its main pages in light and dark, in English and Chinese, on the
// demo's data. A page that does not come up ends it, so no picture is of another page than its name says.
//   pnpm desktop:shots [out-dir]          # default /tmp/gooko-shots
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { DemoLanguage } from "./story.ts";
import { startDemo, wordsOf } from "./window.ts";

const out = resolve(process.argv[2] ?? "/tmp/gooko-shots");
const WAIT = { timeout: 15_000 };
/** For what still moves once a page is there: a dialog that opens, a picture that fades in. */
const SETTLE_MS = 600;

async function shoot(language: DemoLanguage): Promise<number> {
  const words = wordsOf(language);
  const { page, stop } = await startDemo(language);
  let taken = 0;
  try {
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    for (const theme of ["light", "dark"]) {
      const shot = async (name: string) => {
        await page
          .locator("[data-diagram-pending]")
          .first()
          .waitFor({ ...WAIT, state: "detached" });
        await sleep(SETTLE_MS);
        await page.screenshot({ path: join(out, `${name}-${theme}-${language}.png`) });
        taken += 1;
      };
      await page.evaluate((mode) => localStorage.setItem("gooko.theme", mode), theme);
      await page.reload();
      const message = page.locator("[data-chat-scroll] article").first();

      await page.locator("button[data-main-assistant]").click(WAIT);
      await message.waitFor(WAIT);
      await shot("assistant");

      await page.keyboard.press("ControlOrMeta+n");
      await page.getByRole("dialog").waitFor(WAIT);
      await shot("new-task");
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ ...WAIT, state: "detached" });

      const session = page.locator("[data-task-id] button[data-conversation-id]").first();
      await session.click(WAIT);
      await page.locator('[data-task-id] button[data-conversation-id][aria-current="page"]').waitFor(WAIT);
      await message.waitFor(WAIT);
      await shot("session");

      await button(words["nav.inbox"]!).click(WAIT);
      await page.locator("[data-inbox-row]").first().waitFor(WAIT);
      await shot("inbox");

      await button(words["nav.settings"]!).click(WAIT);
      await page.getByRole("heading", { level: 1, name: words["settings.general"]!, exact: true }).waitFor(WAIT);
      await shot("settings");
    }
    return taken;
  } finally {
    await stop();
  }
}

mkdirSync(out, { recursive: true });
let taken = 0;
// One after the other: in a new checkout the first start downloads Electron, which two at once would write over each other.
for (const language of ["en", "zh-CN"] as const) taken += await shoot(language);
console.log(`${taken} pictures in ${out}`);
