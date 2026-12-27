// The managed browser on a real desktop, which no other test has: two people's browsers work at the same time and never
// come to the front, nothing of one shows in the other, and a sign-in outlives a restart. Profiles are in $TMPDIR and
// removed at the end. Go on working in another app meanwhile: what is in front is watched.
//   node spikes/browser.ts
//   node spikes/browser.ts --login https://example.com                     sign in by hand, then see it kept
//   node spikes/browser.ts --login https://example.com --profile <folder>  the same on a copy of an old profile
import { cpSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { BrowserController } from "../src/browser-control.ts";
import { LeaseManager } from "../src/lease.ts";
import { frontPid } from "../src/managed-chrome.ts";

const { values } = parseArgs({ options: { login: { type: "string" }, profile: { type: "string" } } });
const mac = process.platform === "darwin";
const root = mkdtempSync(join(tmpdir(), "gooko-browser-spike-"));
const leases = new LeaseManager();
// A Linux container has no sandbox, and its browser may be elsewhere.
const options = mac ? {} : { app: process.env.GOOKO_TEST_BROWSER, args: ["--no-sandbox"] };
const open: BrowserController[] = [];
function browserOf(person: string, profile = join(root, person)) {
  const browser = new BrowserController(person, profile, leases, options);
  open.push(browser);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const answer = await browser.callTool(person, name, args, join(root, `${person}-files`));
    if (!answer.ok) throw new Error(`${name}: ${answer.code} ${answer.error}`);
    return answer;
  };
  const code = async (source: string) => ((await call("run_code", { code: source })).data as { result?: unknown }).result;
  const ref = async (text: string) => {
    const { snapshot } = (await call("snapshot", { query: text })).data as { snapshot: string };
    return snapshot
      .split("\n")
      .find((line) => line.includes(text))
      ?.match(/\[ref=(\w+)\]/)?.[1];
  };
  return { browser, call, code, ref };
}

let failed = 0;
const check = (name: string, ok: boolean, detail: unknown = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok || detail === "" ? "" : `: ${String(detail).slice(0, 300)}`}`);
};

const site = createServer((request, response) => {
  response.setHeader("content-type", "text/html");
  if (request.url === "/sign-in") response.setHeader("set-cookie", "session=kept; Max-Age=86400");
  if (request.url === "/file") response.setHeader("content-disposition", 'attachment; filename="report.txt"');
  response.end(
    `<title>${request.url}</title><p>cookies: ${request.headers.cookie ?? "none"}</p>
         <a href="/other" target="_blank">A new tab</a> <button onclick="window.open('/popup', '', 'width=400,height=300')">A window</button>
         <a href="/file">A file</a> <input aria-label="Name">`,
  );
});

/** Who was in front while it ran, asked five times a second. */
function watchFront() {
  const seen = new Set<number>();
  let on = mac;
  const done = (async () => {
    while (on) {
      const pid = await frontPid().catch(() => undefined);
      if (pid) seen.add(pid);
      await sleep(200);
    }
  })();
  return async () => {
    on = false;
    await done;
    return seen;
  };
}

async function twoPeople(address: string): Promise<void> {
  const people = [browserOf("alice"), browserOf("bob")];
  const front = watchFront();
  await Promise.all(
    people.map(async ({ call, code, ref }, index) => {
      await call("open", { url: `${address}${index === 0 ? "/sign-in" : "/start"}` });
      await call("open", { url: `${address}/start` });
      await call("click", { ref: await ref("A new tab") });
      await call("open", { url: `${address}/start` });
      await call("click", { ref: await ref("A window") });
      await call("open", { url: `${address}/start` });
      await call("type", { ref: await ref('"Name"'), text: "hello" });
      const { file } = (await call("download", { ref: await ref("A file") })).data as { file: { bytes: number } };
      check(`person ${index + 1}: a download arrives`, file.bytes > 0);
      const { imagePath } = await call("screenshot");
      check(`person ${index + 1}: a screenshot of a window nobody sees`, statSync(imagePath!).size > 3_000, imagePath);
      check(`person ${index + 1}: sites cannot tell it is driven`, (await code("page.evaluate(() => navigator.webdriver)")) === false);
    }),
  );
  const pids = await Promise.all(people.map(({ browser }) => browser.pid()));
  const cookies = await Promise.all(people.map(({ code }) => code("page.evaluate(() => document.cookie)")));
  check("one person's sign-in is not the other's", cookies[0] === "session=kept" && cookies[1] === "", cookies);

  await people[0]!.browser.stop();
  await people[0]!.call("open", { url: `${address}/start` });
  check("a sign-in outlives a restart of the browser", (await people[0]!.code("page.evaluate(() => document.cookie)")) === "session=kept");
  pids.push(await people[0]!.browser.pid());
  const seen = await front();
  if (mac) check("no browser came to the front", !pids.some((pid) => pid && seen.has(pid)), [...seen]);
}

async function byHand(url: string): Promise<void> {
  const profile = join(root, "by-hand");
  // Never the folder itself: this may change what is in it.
  if (values.profile) cpSync(values.profile, profile, { recursive: true, filter: (path) => !/\/Singleton\w+$/.test(path) });
  const { browser, call } = browserOf("dana", profile);
  const ask = createInterface({ input: process.stdin, output: process.stdout });
  await call("open", { url });
  if (values.profile) console.log(`With the old profile, before signing in: ${(await call("screenshot")).imagePath}`);
  await browser.openForLogin();
  await ask.question("Sign in in the window that came to the front, then press Return here. ");
  await browser.stop();
  await call("open", { url });
  await sleep(3_000);
  console.log(`After a restart: ${(await call("screenshot")).imagePath}`);
  await ask.question("Look at the picture: is it still signed in? Return removes it with the profile. ");
  ask.close();
}

try {
  if (values.login) await byHand(values.login);
  else {
    await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
    const address = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
    await twoPeople(address);
    console.log(failed ? `${failed} failed` : "all passed");
  }
} finally {
  await Promise.all(open.map((browser) => browser.stop()));
  site.close();
  site.closeAllConnections();
  rmSync(root, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
