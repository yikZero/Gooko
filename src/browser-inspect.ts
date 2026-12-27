// What a page did and keeps, for the agent: its requests, its console, its cookies and storage. Sign-in tokens in
// requests and messages are left out unless asked for, so that looking at a request does not put them in a conversation.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Page, Request, WebStorage } from "playwright-core";
import { BrowserRefusal } from "./browser-page.ts";
import { SENSITIVE_KEY } from "./mcp/agent.ts";
import { SECRET_LIKE } from "./shared/memory-notes.ts";
import { safeSlice } from "./shared/message-format.ts";

type Args = Readonly<Record<string, unknown>>;

/** The newest of a list that one answer shows. */
const LISTED = 50;
/** A longer text goes into a file. */
const INLINE_CHARS = 16_000;
/** How long the rest of a response may take to come: a stream of events never ends. */
const BODY_MS = 3_000;
const HIDDEN = "(hidden)";

/** The names Gooko knows for credentials, and those a site has for a sign-in. */
const SECRET_NAME = new RegExp(`${SENSITIVE_KEY.source}|passw|pwd|auth(?!or)|session|signature|csrf|xsrf|^(code|key|sig)$`, "i");
const SECRET_VALUES = SECRET_LIKE.map(({ source }) => new RegExp(source, "g"));

/** `text` without the values that sign someone in: by the name they have in JSON, a form or an address, or by their form. */
export function withoutSecrets(text: string): string {
  return SECRET_VALUES.reduce((left, pattern) => left.replace(pattern, HIDDEN), text)
    .replace(/("([\w.$-]{1,80})"\s*:\s*)"(?:[^"\\]|\\.)+"/g, (whole, start: string, name: string) => (SECRET_NAME.test(name) ? `${start}"${HIDDEN}"` : whole))
    .replace(/(^|[\s?&#;"'])([\w.%[\]-]{1,80})=([^&\s#;"'<>]+)/g, (whole, before: string, name: string) =>
      SECRET_NAME.test(name) ? `${before}${name}=${HIDDEN}` : whole,
    )
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]*/g, HIDDEN)
    .replace(/\b(Bearer|Basic) [\w.~+/=-]{8,}/g, `$1 ${HIDDEN}`);
}

const shown = (text: string, args: Args) => (args.secrets === true ? text : withoutSecrets(text));

const wanted = (args: Args) => (typeof args.query === "string" ? args.query.toLowerCase() : "");

/** A text as an answer carries it: whole, or its start and the file with all of it. */
export function textOrFile(dir: string, name: string, text: string): string | { readonly start: string; readonly path: string } {
  if (text.length <= INLINE_CHARS) return text;
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, text);
  return { start: safeSlice(text, 0, 2_000), path };
}

const ids = new WeakMap<Request, string>();
let requests = 0;

function idOf(request: Request): string {
  let id = ids.get(request);
  if (!id) {
    requests += 1;
    id = `r${requests}`;
    ids.set(request, id);
  }
  return id;
}

/** What a page loads to be drawn, which says little about what it does. */
const DRAWING = new Set(["image", "font", "stylesheet", "script", "media", "manifest"]);

const statusOf = (request: Request): string => String(request.existingResponse()?.status() ?? request.failure()?.errorText ?? "pending");

/** The page's last requests, a line each, or one of them whole. */
export async function network(page: Page, args: Args, dir: string): Promise<object> {
  const all = await page.requests();
  for (const request of all) idOf(request);
  if (args.id !== undefined) {
    const request = all.find((one) => idOf(one) === args.id);
    if (!request) throw new BrowserRefusal("REQUEST_GONE", `There is no request "${String(args.id)}" any more: the page's last 100 are kept. List them again.`);
    return await requestInFull(request, args, dir);
  }
  const query = wanted(args);
  const matching = all.filter((request) =>
    query ? `${request.method()} ${request.resourceType()} ${request.url()}`.toLowerCase().includes(query) : !DRAWING.has(request.resourceType()),
  );
  return {
    requests: matching
      .slice(-LISTED)
      .map((request) => `${idOf(request)} ${request.method()} ${statusOf(request)} ${request.resourceType()} ${safeSlice(shown(request.url(), args), 0, 300)}`),
    ...(matching.length > LISTED ? { earlier: matching.length - LISTED } : {}),
  };
}

async function requestInFull(request: Request, args: Args, dir: string) {
  const headers = (all: Readonly<Record<string, string>>) =>
    Object.fromEntries(Object.entries(all).map(([name, value]) => [name, args.secrets !== true && SECRET_NAME.test(name) ? HIDDEN : shown(value, args)]));
  const sent = request.postData();
  const response = request.existingResponse();
  const type = response?.headers()["content-type"] ?? "";
  // Playwright waits for the end of a response, however long that takes.
  const open = Symbol("open");
  const got = response && (await Promise.race([response.body().catch(() => undefined), sleep(BODY_MS, open)]));
  const body = typeof got === "symbol" ? undefined : got;
  const text = body && (/^text\/|json|xml|javascript|x-www-form-urlencoded/.test(type) || type === "");
  const file = () => {
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `response-${idOf(request)}`);
    writeFileSync(path, body!);
    return { path, bytes: body!.length };
  };
  return {
    request: {
      method: request.method(),
      url: shown(request.url(), args),
      headers: headers(await request.allHeaders()),
      ...(sent ? { body: textOrFile(dir, `request-${idOf(request)}.txt`, shown(sent, args)) } : {}),
    },
    response: response
      ? {
          status: response.status(),
          headers: headers(await response.allHeaders()),
          // Chrome keeps the bodies of a page only as long as it is open, and not the largest.
          body:
            got === open
              ? "(still coming in)"
              : !body
                ? "(no longer there)"
                : text
                  ? textOrFile(dir, `response-${idOf(request)}.txt`, shown(body.toString("utf8"), args))
                  : file(),
        }
      : statusOf(request),
  };
}

/** What the page wrote to its console since it was opened, and the errors nobody caught in it. */
export async function consoleOf(page: Page, args: Args): Promise<object> {
  const query = wanted(args);
  const messages = (await page.consoleMessages()).map((message) => {
    const { url, lineNumber } = message.location();
    return { type: message.type() as string, text: message.text(), from: url ? ` (${url}:${lineNumber + 1})` : "" };
  });
  const errors = (await page.pageErrors()).map((error) => ({ type: "uncaught", text: error.stack || error.message, from: "" }));
  const lines = [...messages, ...errors]
    .filter(({ type }) => args.errors !== true || ["error", "warning", "assert", "uncaught"].includes(type))
    .map(({ type, text, from }) => `${type}: ${safeSlice(shown(text, args), 0, 1_000)}${shown(from, args)}`)
    .filter((line) => line.toLowerCase().includes(query));
  return { messages: lines.slice(-LISTED), ...(lines.length > LISTED ? { earlier: lines.length - LISTED } : {}) };
}

const AREAS = ["cookies", "local", "session"] as const;

/** Reads the cookies or the storage the page's site keeps, after setting and removing what was asked. */
export async function storage(page: Page, args: Args): Promise<object> {
  const area = AREAS.find((one) => one === args.area);
  if (!area) throw new BrowserRefusal("INVALID_ARGS", 'storage requires area: "cookies" | "local" | "session".');
  if (!/^https?:/.test(page.url())) throw new BrowserRefusal("INVALID_ARGS", "The tab shows no site yet: open one first.");
  const set = Object.entries((args.set ?? {}) as Record<string, unknown>).map(([name, value]) => ({
    name,
    value: typeof value === "string" ? value : JSON.stringify(value),
  }));
  const remove = new Set(Array.isArray(args.remove) ? args.remove : []);
  const kept =
    area === "cookies" ? await changeCookies(page, set, remove) : await changeItems(area === "local" ? page.localStorage : page.sessionStorage, set, remove);
  if (set.length > 0 || remove.size > 0) return { names: kept.map(({ name }) => name) };
  const query = wanted(args);
  return { items: kept.filter(({ name }) => name.toLowerCase().includes(query)) };
}

type Items = readonly { readonly name: string; readonly value: string }[];

async function changeItems(items: WebStorage, set: Items, remove: ReadonlySet<unknown>): Promise<Items> {
  for (const { name, value } of set) await items.setItem(name, value);
  for (const name of remove) await items.removeItem(String(name));
  return await items.items();
}

async function changeCookies(page: Page, set: Items, remove: ReadonlySet<unknown>): Promise<Items> {
  const [context, url] = [page.context(), page.url()];
  const before = await context.cookies(url);
  for (const { name, value } of set) {
    // One the site has already keeps its own domain, path and end.
    const known = before.find((cookie) => cookie.name === name);
    await context.addCookies([known ? { ...known, value } : { name, value, url: new URL("/", url).href }]);
  }
  for (const { name, domain, path } of before) if (remove.has(name)) await context.clearCookies({ name, domain, path });
  return await context.cookies(url);
}
