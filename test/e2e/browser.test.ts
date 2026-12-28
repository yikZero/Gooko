// The managed browser with a real Chrome (headless) and a site of its own: what the agent's browser tool answers.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, truncateSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { basename, dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright-core";
import { BrowserController } from "../../src/browser-control.ts";
import { JOIN } from "../../src/browser-join.ts";
import { LeaseManager } from "../../src/lease.ts";
import { findChrome, runningChrome } from "../../src/managed-chrome.ts";
import { scratch } from "../temp.ts";

const PAGES: Record<string, string> = {
  "/form": `<title>Form</title>
    <input aria-label="Name" value="Ali"><input type="password" aria-label="Password" value="correct horse">
    <textarea aria-label="Note"></textarea>
    <select aria-label="Size"><option value="s">Small</option><option value="l">Large</option></select>
    <form onsubmit="event.preventDefault(); said.textContent = 'searched ' + q.value"><input id="q" aria-label="Search"></form>
    <button onclick="said.textContent = 'answer ' + confirm('Sure?')">Ask</button>
    <input type="file" id="file" hidden onchange="said.textContent = 'picked ' + this.files[0].name"><button onclick="file.click()">Attach</button>
    <div style="position:relative"><button onclick="said.textContent = 'reached'">Under</button><div style="position:absolute;inset:0"></div></div>
    <iframe srcdoc="<button onclick=&quot;parent.said.textContent = 'framed'&quot;>Inside</button>"></iframe>
    <p id="said" role="status"></p>`,
  "/links": `<title>Links</title><a href="/form" target="_blank">New tab</a><a href="/export" target="_blank">Export</a>
    <button onclick="this.remove()">Go away</button>`,
  "/order": `<title>Order</title>
    <input aria-label="Name" value="old"><input type="number" aria-label="Count"><input type="checkbox" aria-label="Gift" checked>
    <select aria-label="Size"><option value="s">Small</option><option value="l">Large</option></select><button>Plain</button>
    <button onclick="setTimeout(() => said.textContent = 'All done', 600)">Send</button>
    <button onclick="fetch('/api?token=abc123&amp;page=2', { method: 'POST', body: JSON.stringify({ password: 'hunter2', city: 'Rome' }) })">Load</button>
    <button onclick="console.log('step one'); console.error('no price for id_token=xyz'); setTimeout(() => { throw new Error('broken') })">Log</button>
    <p id="said" role="status">Waiting</p>`,
  "/feed": `<title>Feed</title><p id="said" role="status">Quiet</p><script>new EventSource("/events").onmessage = () => { said.textContent = "Live" }</script>`,
  "/stuck": `<title>Stuck</title><button onclick="setTimeout(() => { for (;;); })">Never end</button><button onclick="setTimeout(() => {}, 0)">Plain</button>`,
  "/long": `<title>Long</title><ul>${Array.from({ length: 900 }, (_, n) => `<li>Row number ${n} <button>Open ${n}</button></li>`).join("")}</ul>`,
};

/** What a service's key looks like, whatever its field is called. */
const KEY = `sk-${"k3y".repeat(10)}`;

let site: Server;
let address: string;
const root = scratch("browser");
const app = process.env.GOOKO_TEST_BROWSER ?? findChrome();
const browsers: BrowserController[] = [];

async function until<T>(check: () => T | undefined | Promise<T | undefined>): Promise<T> {
  for (const deadline = Date.now() + 10_000; Date.now() < deadline; await sleep(50)) {
    const found = await check();
    if (found !== undefined) return found;
  }
  return assert.fail("it never came");
}

/** A browser as Gooko makes one, but headless (and without a sandbox, which a container does not allow). */
function browserOf(person: string, leases = new LeaseManager(), idleMs?: number, callMs?: number): BrowserController {
  const browser = new BrowserController(person, join(root, person), leases, { app, args: ["--headless=new", "--no-sandbox"], idleMs, callMs });
  browsers.push(browser);
  return browser;
}

const executable = (path: string) => (path.endsWith(".app") ? join(path, "Contents", "MacOS", basename(path, ".app")) : path);

/** Calls as one conversation makes them; `ref` finds an element of the current page by its line in a snapshot. */
function use(browser: BrowserController, conversation = "c1") {
  const dir = join(root, "evidence", conversation);
  const call = (name: string, args: Record<string, unknown> = {}) => browser.callTool(conversation, name, args, dir);
  const outline = async (args: Record<string, unknown> = {}) => {
    const read = await call("snapshot", args);
    assert.ok(read.ok, read.error);
    return (read.data as { snapshot: string }).snapshot;
  };
  const ref = async (line: string) => {
    const found = (await outline()).split("\n").find((text) => text.includes(line));
    return /\[ref=(\w+)\]/.exec(found ?? "")?.[1] ?? assert.fail(`nothing on the page says ${line}`);
  };
  const said = async () => /status[^\n]*: (.*)/.exec(await outline())?.[1];
  return { dir, call, outline, ref, said };
}

before(async () => {
  assert.ok(app, "This test needs Chrome: install it, or name one in GOOKO_TEST_BROWSER");
  site = createServer((request, response) => {
    if (request.url === "/export") {
      response.setHeader("content-type", "text/csv");
      response.setHeader("content-disposition", 'attachment; filename="Q4 report.csv"');
      response.end("a,b\n1,2\n");
      return;
    }
    if (request.url === "/events") {
      response.setHeader("content-type", "text/event-stream");
      response.write("data: 1\n\n");
      return;
    }
    if (request.url?.startsWith("/api")) {
      response.setHeader("content-type", "application/json");
      response.setHeader("set-cookie", "sid=s3cret; HttpOnly");
      response.end(JSON.stringify({ access_token: "t0ps3cret", total: 3, value: KEY }));
      return;
    }
    response.setHeader("content-type", "text/html");
    response.end(PAGES[request.url ?? ""] ?? "");
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  address = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
});

after(async () => {
  await Promise.all(browsers.map((browser) => browser.stop()));
  site.close();
  site.closeAllConnections();
});

test("fields, choices, frames, covered buttons, dialogs and files work by the refs of a snapshot, and a password is never read out", async () => {
  const { call, outline, ref, said } = use(browserOf("alice"));
  const opened = await call("open", { url: `${address}/form`, snapshot: true });
  assert.ok(opened.ok, opened.error);
  const page = (opened.data as { snapshot: string }).snapshot;
  assert.match(page, /textbox "Name".*: Ali/);
  assert.match(page, /textbox "Password".*: \(hidden\)/);
  assert.doesNotMatch(page, /correct horse/);

  await call("type", { ref: await ref('"Name"'), text: "ce" });
  assert.match(await outline(), /textbox "Name".*: Alice/);
  await call("type", { ref: await ref('"Name"'), text: "Bob", replace: true, mode: "keystrokes" });
  assert.match(await outline(), /textbox "Name".*: Bob/);
  await call("type", { ref: await ref('"Search"'), text: "shoes\n" });
  assert.equal(await said(), "searched shoes");
  await call("select", { ref: await ref('"Size"'), label: "Large" });
  assert.match(await outline(), /option "Large" \[selected\]/);
  await call("click", { ref: await ref('"Inside"') });
  assert.equal(await said(), "framed");

  const covered = await call("click", { ref: await ref('"Under"') });
  assert.equal(covered.code, "COVERED", covered.error);
  await call("click", { ref: await ref('"Under"'), input_route: "dom_event" });
  assert.equal(await said(), "reached");

  const asked = await call("click", { ref: await ref('"Ask"') });
  assert.deepEqual(asked.dialog, { type: "confirm", message: "Sure?" });
  assert.equal((await call("snapshot")).code, "DIALOG_OPEN");
  assert.equal((await call("dialog", { action: "accept" })).ok, true);
  assert.equal(await said(), "answer true");

  const file = join(root, "picture.png");
  writeFileSync(file, "png");
  await call("upload", { ref: await ref('"Attach"'), files: [file] });
  assert.equal(await said(), "picked picture.png");
  // Handed over by its path: Playwright refuses to send a browser elsewhere more than 50 MB.
  const film = join(root, "film.mp4");
  writeFileSync(film, "");
  truncateSync(film, 60 * 1024 * 1024);
  await call("upload", { ref: await ref('"Attach"'), files: [film] });
  assert.equal(await said(), "picked film.mp4");

  const shot = await call("screenshot");
  assert.deepEqual([...readFileSync(shot.imagePath!).subarray(0, 2)], [0xff, 0xd8]);
});

test("a form is filled in one call, and a call waits for a text to come or to go", async () => {
  const { call, outline, ref } = use(browserOf("henry"));
  await call("open", { url: `${address}/order` });
  const fields = [
    { ref: await ref('"Name"'), value: "Alice" },
    { ref: await ref('"Count"'), value: 3 },
    { ref: await ref('"Gift"'), value: false },
    { ref: await ref('"Size"'), value: "Large" },
  ];
  assert.equal((await call("fill_form", { fields })).ok, true);
  const page = await outline();
  assert.match(page, /"Name".*: Alice/);
  assert.match(page, /"Count".*: "3"/);
  assert.doesNotMatch(page, /checkbox "Gift" \[checked\]/);
  assert.match(page, /option "Large" \[selected\]/);
  const half = await call("fill_form", {
    fields: [
      { ref: fields[0]!.ref, value: "Bob" },
      { ref: await ref('"Plain"'), value: "x" },
    ],
  });
  assert.equal(half.code, "NOT_EDITABLE");
  assert.match(half.error!, /^Field 2 /);

  await call("click", { ref: await ref('"Send"') });
  assert.equal((await call("wait_for", { text: "All done" })).ok, true);
  assert.equal((await call("wait_for", { gone: "Waiting" })).ok, true);
  assert.equal((await call("wait_for", { gone: "All done", timeout_seconds: 1 })).code, "TIMEOUT");
});

test("requests, console and storage can be read, with sign-in tokens only when they are asked for", async () => {
  const { call, ref } = use(browserOf("iris"));
  await call("open", { url: `${address}/order` });
  await call("click", { ref: await ref('"Load"') });
  const line = await until(async () => {
    const { requests } = (await call("network", { query: "/api" })).data as { requests: string[] };
    return requests.find((one) => / 200 /.test(one));
  });
  assert.match(line, /^r\d+ POST 200 fetch .*\/api\?token=\(hidden\)&page=2$/);
  const id = line.split(" ")[0];
  const whole = JSON.stringify((await call("network", { id })).data);
  assert.match(whole, /Rome/);
  assert.match(whole, /total/);
  assert.doesNotMatch(whole, /hunter2|t0ps3cret|s3cret|abc123|k3yk3y/);
  const open = JSON.stringify((await call("network", { id, secrets: true })).data);
  for (const secret of ["hunter2", "t0ps3cret", "sid=s3cret", "abc123"]) assert.ok(open.includes(secret), secret);

  await call("click", { ref: await ref('"Log"') });
  const { messages } = (await call("console", { errors: true })).data as { messages: string[] };
  assert.equal(messages.length, 2);
  assert.match(messages[0]!, /^error: no price for id_token=\(hidden\)/);
  assert.match(messages[1]!, /^uncaught: Error: broken/);

  const cookies = async () => ((await call("storage", { area: "cookies" })).data as { items: { name: string; value: string }[] }).items;
  assert.deepEqual(
    (await cookies()).map(({ name, value }) => [name, value]),
    [["sid", "s3cret"]],
  );
  await call("storage", { area: "cookies", set: { sid: "other", lang: "it" }, remove: ["none"] });
  // Changed where it was, not doubled.
  assert.deepEqual((await cookies()).map(({ name, value }) => `${name}=${value}`).sort(), ["lang=it", "sid=other"]);
  await call("storage", { area: "cookies", remove: ["sid"] });
  assert.deepEqual(
    (await cookies()).map(({ name }) => name),
    ["lang"],
  );
  await call("storage", { area: "local", set: { theme: "dark", gone: "1" }, remove: ["gone"] });
  assert.deepEqual(((await call("storage", { area: "local" })).data as { items: unknown }).items, [{ name: "theme", value: "dark" }]);
});

test("code runs on the tab, and neither an endless loop nor a crash in it stops the browser or its downloads", async () => {
  const { dir, call, ref, said } = use(browserOf("jack"), "code");
  await call("open", { url: `${address}/form` });
  const run = (code: string, timeout_seconds?: number) => call("run_code", { code, timeout_seconds });
  assert.deepEqual(
    (await run("await page.getByLabel('Name').fill('Zoe'); console.log('typed'); return { name: await page.getByLabel('Name').inputValue() }")).data,
    {
      url: `${address}/form`,
      result: { name: "Zoe" },
      output: "typed",
    },
  );
  assert.equal(((await run("async (page) => page.title()")).data as { result: string }).result, "Form");
  assert.match((await run("page.nothing()")).error!, /page\.nothing is not a function/);

  // A dialog the code leaves is the agent's to answer.
  const left = await run("page.getByText('Ask').click({ noWaitAfter: true }).catch(() => {}); await new Promise((r) => setTimeout(r, 1000))");
  assert.deepEqual(left.dialog, { type: "confirm", message: "Sure?" });
  await call("dialog", { action: "accept" });
  assert.equal(await said(), "answer true");
  const answered = await run("page.once('dialog', (dialog) => dialog.dismiss()); await page.getByText('Ask').click(); return 1");
  assert.equal(answered.dialog, undefined, answered.error);
  assert.equal(await said(), "answer false");

  assert.equal((await run("for (;;);", 2)).code, "TIMEOUT");
  assert.equal((await run("process.exit(3)")).code, "CODE_FAILED");
  const moved = await run(`const next = await context.newPage(); await next.goto('${address}/links')`);
  assert.equal(moved.new_tab?.title, "Links");
  const saved = await call("download", { ref: await ref('"Export"') });
  assert.deepEqual(saved.data, { file: { path: join(dir, "Q4 report.csv"), bytes: 8 } });
});

test("a response that never ends, a page that never answers and code that leaves a process behind each end their call", async () => {
  const { call, ref, said } = use(browserOf("kim", undefined, undefined, 6_000));
  await call("open", { url: `${address}/feed` });
  assert.equal(await said(), "Live");
  const { requests } = (await call("network", { query: "/events" })).data as { requests: string[] };
  const feed = await call("network", { id: requests[0]!.split(" ")[0] });
  assert.equal((feed.data as { response: { body: string } }).response.body, "(still coming in)");

  // Its own group and the output held open: neither ends with the code's process.
  const spawns = "process.getBuiltinModule('node:child_process').spawn('sleep', ['61.7'], { detached: true, stdio: 'inherit' });";
  assert.equal((await call("run_code", { code: `${spawns} await new Promise(() => {})`, timeout_seconds: 2 })).code, "TIMEOUT");
  assert.equal(spawnSync("pgrep", ["-f", "sleep 61.7"], { encoding: "utf8" }).stdout, "");

  const { tab } = (await call("open", { url: `${address}/stuck` })).data as { tab: string };
  const plain = await ref("Plain");
  await call("click", { ref: await ref("Never end") });
  // The other tabs go on while one hangs.
  assert.equal((await call("click", { ref: plain, tab })).code, "PAGE_STUCK");
  assert.equal((await call("open", { url: `${address}/links` })).ok, true);
});

test("a page that crashes during a call is not said to be done, and one that hangs keeps no other tab from the agent's code", async () => {
  const browser = browserOf("lou");
  const { call, ref } = use(browser);
  await call("open", { url: `${address}/stuck` });
  const plain = await ref("Plain");
  await call("click", { ref: await ref("Never end") });
  // The click waits for the page, which goes.
  const clicking = call("click", { ref: plain });
  await sleep(1_000);
  const joined = await chromium.connectOverCDP(`http://127.0.0.1:${(await runningChrome(join(root, "lou")))!.port}`, { ...JOIN, noDefaults: true });
  const { processInfo } = await (await joined.newBrowserCDPSession()).send("SystemInfo.getProcessInfo");
  for (const { type, id } of processInfo) if (type === "renderer") process.kill(id, "SIGKILL");
  await joined.close();
  assert.equal((await clicking).code, "PAGE_CRASHED");

  const first = (await call("open", { url: `${address}/stuck` })).data as { tab: string };
  assert.equal((await call("run_code", { code: `const next = await context.newPage(); await next.goto("${address}/links")` })).new_tab?.title, "Links");
  await call("click", { tab: first.tab, ref: await refIn(first.tab) });
  const tabs = (await call("tabs")).data as { tabs: { tab: string; url: string }[] };
  const links = tabs.tabs.find(({ url }) => url.endsWith("/links"))!;
  assert.equal(((await call("run_code", { tab: links.tab, code: "page.title()" })).data as { result?: string }).result, "Links");

  async function refIn(tab: string) {
    const { snapshot } = (await call("snapshot", { tab })).data as { snapshot: string };
    return /Never end[^\n]*\[ref=(\w+)\]/.exec(snapshot)![1];
  }
});

test("a tab a link opens is used next, and a download keeps its name, also when it starts in another tab", async () => {
  const { dir, call, ref } = use(browserOf("bob"));
  await call("open", { url: `${address}/links` });
  const away = await ref('"Go away"');
  await call("click", { ref: away });
  assert.equal((await call("click", { ref: away })).code, "STALE_REF");

  const saved = await call("download", { ref: await ref('"Export"') });
  assert.deepEqual(saved.data, { file: { path: join(dir, "Q4 report.csv"), bytes: 8 } });
  // A plain click on it brings the file too, under a name of its own.
  const { downloads } = await call("click", { ref: await ref('"Export"') });
  const next = downloads ?? (await until(async () => (await call("tabs")).downloads));
  assert.deepEqual(
    next.map(({ path }) => [dirname(path), basename(path)]),
    [[dir, "Q4 report-2.csv"]],
  );

  const clicked = await call("click", { ref: await ref('"New tab"') });
  assert.equal(clicked.new_tab?.title, "Form");
  assert.ok(await ref('"Search"'));
  const { tabs } = (await call("tabs")).data as { tabs: { tab: string; title: string; active: boolean }[] };
  assert.deepEqual(
    tabs.map(({ title, active }) => [title, active]),
    [
      ["Links", false],
      ["Form", true],
    ],
  );
  const gone = await call("snapshot", { tab: "t99" });
  assert.equal(gone.code, "TAB_NOT_FOUND");
  assert.equal((gone.data as { tabs: unknown[] }).tabs.length, 2);
});

test("a long page comes in parts whose refs all work, and a query or a scope narrows it", async () => {
  const { call, outline } = use(browserOf("carol"));
  const first = (await call("open", { url: `${address}/long`, snapshot: true })).data as { snapshot: string; continuation: string };
  assert.doesNotMatch(first.snapshot, /Open 899/);
  let part = first;
  while (part.continuation) part = (await call("snapshot", { continuation: part.continuation })).data as typeof first;
  const last = /"Open 899" \[ref=(\w+)\]/.exec(part.snapshot)?.[1];
  assert.equal((await call("click", { ref: last })).ok, true);

  const found = await outline({ query: "row number 512" });
  assert.match(found, /Open 512/);
  assert.doesNotMatch(found, /Open 513/);
  const row = /listitem \[ref=(\w+)\]/.exec(found)?.[1];
  assert.match(await outline({ scope_ref: row }), /^- listitem.*\n {2}- .*Row number 512.*\n {2}- button "Open 512"/);
});

test("two people's browsers share nothing, and one conversation at a time has a person's", async () => {
  const leases = new LeaseManager();
  const [dana, erin] = [browserOf("dana", leases), browserOf("erin", leases)];
  const [hers, theirs] = [use(dana, "d1"), use(erin, "e1")];
  await Promise.all([hers.call("open", { url: `${address}/form` }), theirs.call("open", { url: `${address}/links` })]);
  assert.notEqual(await dana.pid(), await erin.pid());
  assert.equal(((await hers.call("tabs")).data as { tabs: unknown[] }).tabs.length, 1);
  assert.equal((await use(dana, "d2").call("tabs")).code, "RESOURCE_BUSY");
  await hers.call("release_lease");
  assert.equal((await use(dana, "d2").call("tabs")).ok, true);
});

test("a browser that went away starts again with the next call, which says what was open and acts on nothing old", async () => {
  const browser = browserOf("frank");
  const { call } = use(browser);
  await call("open", { url: `${address}/form` });
  process.kill((await browser.pid())!, "SIGKILL");
  await until(() => !browser.status().running || undefined);
  const clicked = await call("click", { ref: "e2" });
  assert.equal(clicked.code, "BROWSER_RESTARTED");
  assert.deepEqual(clicked.restarted, { previous_urls: [`${address}/form`] });
  assert.equal((await call("open", { url: `${address}/links` })).restarted, undefined);
});

test("an unused browser quits, and so does one an earlier Gooko left running", async () => {
  const profile = join(root, "grace");
  await use(browserOf("grace", undefined, 200)).call("tabs");
  await until(async () => ((await runningChrome(profile)) ? undefined : true));

  await use(browserOf("grace")).call("tabs");
  assert.ok(await runningChrome(profile));
  await browserOf("grace").stop();
  assert.equal(await runningChrome(profile), undefined);
});

test("a call that comes while the browser quits gets a new one, and a browser that cannot be joined is replaced", async () => {
  const browser = browserOf("mia");
  const { call } = use(browser);
  await call("open", { url: `${address}/form` });
  const before = await browser.pid();
  const quitting = browser.stop();
  assert.equal((await call("open", { url: `${address}/links` })).ok, true);
  await quitting;
  assert.notEqual(await browser.pid(), before);
  await browser.stop();

  // Started on the profile by someone else, without a port to join it at.
  const other = spawn(executable(app!), [`--user-data-dir=${join(root, "mia")}`, "--headless=new", "--no-sandbox", "--no-first-run", "about:blank"], {
    stdio: "ignore",
  });
  await until(() => runningChrome(join(root, "mia")));
  assert.equal((await call("open", { url: `${address}/links` })).ok, true);
  assert.notEqual(await browser.pid(), other.pid);
});
