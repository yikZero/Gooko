// What the browser tool does on one page, through Playwright: elements are named by the refs of the page's outline
// (src/browser-snapshot.ts), and a failure comes back as a code the agent can act on.

import { statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Locator, Page } from "playwright-core";
import { withoutPasswords } from "./browser-snapshot.ts";
import { POINTER_ACTIONS } from "./browser-tools.ts";
import { safeSlice } from "./shared/message-format.ts";

/** How long an element may take to be there, still and uncovered. */
export const ACTION_MS = 5_000;
const READ_MS = 15_000;
/** How long a page may take to load; past that it is read as it is. */
const OPEN_MS = 30_000;
const LOADED_MS = 5_000;

type Args = Readonly<Record<string, unknown>>;

/** A call that was turned down or failed, with its code. */
export class BrowserRefusal extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** What Playwright said, without its log and colours. */
function said(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the colour codes of Playwright's log
  return text.replace(/\u001b\[\d+m/g, "");
}

// Playwright's own class is not asked for: it would load the whole package with the server.
const timedOut = (error: unknown): boolean => error instanceof Error && error.name === "TimeoutError";

export function refusal(error: unknown): BrowserRefusal {
  if (error instanceof BrowserRefusal) return error;
  const text = said(error);
  const covering = /^.*- (.+) intercepts pointer events/m.exec(text)?.[1];
  if (covering) {
    return new BrowserRefusal(
      "COVERED",
      `Another element is over this one and would get the click: ${JSON.stringify(safeSlice(covering, 0, 300))}. Close it, or if nothing visible is there, click with input_route: "dom_event".`,
    );
  }
  if (/Target crashed|page has crashed/i.test(text)) return new BrowserRefusal("PAGE_CRASHED", "The page crashed: open it again.");
  const first = safeSlice(text.split("\nCall log:")[0]!.trim(), 0, 600);
  if (timedOut(error)) {
    const last = text.split("\n").findLast((line) => /- (element|waiting|locator) /.test(line));
    return new BrowserRefusal(
      "TIMEOUT",
      `${first}${last ? ` Last seen: ${safeSlice(last.replace(/^[\s-]+/, ""), 0, 300)}.` : ""} Snapshot to see what the page shows now.`,
    );
  }
  return new BrowserRefusal("ACTION_FAILED", first);
}

const invalid = (message: string) => new BrowserRefusal("INVALID_ARGS", message);

/** The element a ref names, checked to be there: an action on one that is gone would only wait for it. */
async function element(page: Page, ref: unknown, name = "ref"): Promise<Locator> {
  if (typeof ref !== "string" || !ref) throw invalid(`This needs ${name}: a ref from the latest snapshot.`);
  const found = /^(f\d+)?e\d+$/.test(ref) ? page.locator(`aria-ref=${ref}`) : undefined;
  if (!found || (await found.count().catch(() => 0)) === 0) {
    throw new BrowserRefusal("STALE_REF", `No element has the ref "${ref}" now: the page changed. Snapshot again and use its refs.`);
  }
  return found;
}

export async function outlineOf(page: Page): Promise<string> {
  const outline = await page.ariaSnapshot({ mode: "ai", timeout: READ_MS });
  const held = await Promise.all(
    page.frames().map((frame) =>
      frame
        .locator("input[type=password]")
        .evaluateAll((fields) => fields.map((field: unknown) => (field as { value: string }).value))
        // A frame that went away meanwhile.
        .catch(() => []),
    ),
  );
  return withoutPasswords(outline, held.flat());
}

/** Goes to a page and gives it a moment to load; false when the address was a download, which leaves the page as it was. */
export async function goTo(page: Page, url: string): Promise<boolean> {
  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: OPEN_MS });
  } catch (error) {
    const text = said(error);
    if (/Download is starting/.test(text)) return false;
    if (timedOut(error)) throw new BrowserRefusal("NAVIGATION_TIMEOUT", `${url} did not load within ${OPEN_MS / 1000} s.`);
    throw new BrowserRefusal("NAVIGATION_FAILED", /net::\S+/.exec(text)?.[0] ?? refusal(error).message);
  }
  await page.waitForLoadState("load", { timeout: LOADED_MS }).catch(() => undefined);
  return true;
}

/** What the page runs for a click past what covers the element: a menu may open on the press already, not on the click. */
function pressed(element: unknown): void {
  type EventClass = new (type: string, init: object) => unknown;
  const el = element as {
    dispatchEvent(event: unknown): void;
    click(): void;
    ownerDocument: { defaultView: { PointerEvent: EventClass; MouseEvent: EventClass } };
  };
  const { PointerEvent, MouseEvent } = el.ownerDocument.defaultView;
  const init = { bubbles: true, cancelable: true, composed: true, button: 0 };
  el.dispatchEvent(new PointerEvent("pointerdown", { ...init, pointerType: "mouse", isPrimary: true }));
  el.dispatchEvent(new MouseEvent("mousedown", init));
  el.dispatchEvent(new PointerEvent("pointerup", { ...init, pointerType: "mouse", isPrimary: true }));
  el.dispatchEvent(new MouseEvent("mouseup", init));
  el.click();
}

export async function click(page: Page, args: Args): Promise<void> {
  const target = await element(page, args.ref);
  if (args.input_route === "dom_event") await target.evaluate(pressed);
  else await target.click();
}

/** What the page runs on the field: the caret after what is there. True for a field where Enter does not add a line. */
function caretToEnd(field: unknown): boolean {
  const el = field as {
    tagName: string;
    value?: string;
    focus(): void;
    setSelectionRange?(from: number, to: number): void;
    ownerDocument: { getSelection(): { selectAllChildren(node: unknown): void; collapseToEnd(): void } | null };
  };
  el.focus();
  if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") {
    try {
      el.setSelectionRange?.(el.value?.length ?? 0, el.value?.length ?? 0);
    } catch {
      // An email or number field has no caret to set: focus left it at the end.
    }
    return el.tagName === "INPUT";
  }
  const selection = el.ownerDocument.getSelection();
  selection?.selectAllChildren(el);
  selection?.collapseToEnd();
  return false;
}

async function writable(field: Locator): Promise<void> {
  if (!(await field.isEditable().catch(() => false))) throw new BrowserRefusal("NOT_EDITABLE", "Nothing can be typed into this element.");
}

export async function type(page: Page, args: Args): Promise<void> {
  if (typeof args.text !== "string") throw invalid("type needs text.");
  const field = await element(page, args.ref);
  await writable(field);
  if (args.replace === true) await field.fill("");
  const singleLine = await field.evaluate(caretToEnd);
  const enter = singleLine && args.text.endsWith("\n");
  const text = enter ? args.text.slice(0, -1) : args.text;
  if (args.mode === "keystrokes") await page.keyboard.type(text);
  else if (text) await page.keyboard.insertText(text);
  if (enter) await page.keyboard.press("Enter");
}

export async function pointer(page: Page, args: Args): Promise<void> {
  if (!(POINTER_ACTIONS as readonly unknown[]).includes(args.action)) {
    throw invalid(`pointer needs action: ${POINTER_ACTIONS.join(", ")}. A plain click is the click tool.`);
  }
  if (args.action === "scroll") {
    if (args.ref !== undefined) await (await element(page, args.ref)).hover();
    else {
      const size = await page.evaluate<{ x: number; y: number }>("({ x: innerWidth / 2, y: innerHeight / 2 })");
      await page.mouse.move(size.x, size.y);
    }
    await page.mouse.wheel(Number(args.delta_x) || 0, Number(args.delta_y) || 0);
    return;
  }
  const target = await element(page, args.ref);
  if (args.action === "hover") await target.hover();
  else if (args.action === "right_click") await target.click({ button: "right" });
  else if (args.action === "double_click") await target.dblclick();
  else await target.dragTo(await element(page, args.destination_ref, "destination_ref"));
}

export async function select(page: Page, args: Args): Promise<void> {
  const { value, label } = args;
  const target = await element(page, args.ref);
  if (typeof value === "string") await target.selectOption({ value });
  else if (typeof label === "string") await target.selectOption({ label });
  else throw invalid("select needs value or label.");
}

/** Sets each field in turn, by what it is: a box ticked, an option chosen, a text replaced. */
export async function fillForm(page: Page, args: Args): Promise<void> {
  const fields = Array.isArray(args.fields) ? (args.fields as readonly { readonly ref?: unknown; readonly value?: unknown }[]) : [];
  if (fields.length === 0) throw invalid("fill_form needs fields: [{ ref, value }, …].");
  for (const [index, field] of fields.entries()) {
    try {
      const target = await element(page, field?.ref);
      const { value } = field;
      if (typeof value === "boolean") await target.setChecked(value);
      else if (typeof value !== "string" && typeof value !== "number") throw invalid("Its value is a text, or true or false for a box.");
      else if (await target.evaluate((el: unknown) => (el as { tagName: string }).tagName === "SELECT")) await target.selectOption(String(value));
      else {
        await writable(target);
        await target.fill(String(value));
      }
    } catch (error) {
      const { code, message } = refusal(error);
      throw new BrowserRefusal(code, `Field ${index + 1} (${String(field?.ref)}), with the ${index} before it filled: ${message}`);
    }
  }
}

/** Waits until a text shows on the page, in any frame, or until it is gone. */
export async function waitFor(page: Page, args: Args): Promise<void> {
  const [text, gone] = [args.text, args.gone].map((value) => (typeof value === "string" && value ? value : undefined));
  if ((text === undefined) === (gone === undefined)) throw invalid("wait_for needs text or gone, one of them.");
  const seconds = Math.min(Math.max(Number(args.timeout_seconds) || 10, 1), 60);
  const there = async () => {
    const counts = page.frames().map((frame) =>
      frame
        .getByText((text ?? gone)!)
        .filter({ visible: true })
        .count()
        // A frame that is loading or went away.
        .catch(() => 0),
    );
    return (await Promise.all(counts)).some((count) => count > 0);
  };
  for (const deadline = Date.now() + seconds * 1_000; (await there()) !== (text !== undefined); await sleep(250)) {
    if (Date.now() > deadline) {
      throw new BrowserRefusal(
        "TIMEOUT",
        `${JSON.stringify(text ?? gone)} ${text ? "did not show" : "was still there"} after ${seconds} s. Snapshot to see what the page shows.`,
      );
    }
  }
}

export async function upload(page: Page, args: Args): Promise<void> {
  const files = Array.isArray(args.files) ? args.files.filter((file): file is string => typeof file === "string") : [];
  if (files.length === 0) throw invalid("upload needs files: absolute paths.");
  for (const file of files) {
    if (!isAbsolute(file) || !statSync(file, { throwIfNoEntry: false })?.isFile())
      throw new BrowserRefusal("FILE_NOT_FOUND", `No file at ${file} (an absolute path).`);
  }
  const target = await element(page, args.ref);
  if (await target.evaluate((el: unknown) => (el as { type?: string }).type === "file")) {
    await target.setInputFiles(files);
    return;
  }
  const [chooser] = await Promise.all([page.waitForEvent("filechooser", { timeout: ACTION_MS }), target.click()]);
  await chooser.setFiles(files);
}

export interface Clip {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export function clipOf(value: unknown): Clip | undefined {
  if (value === undefined) return undefined;
  const { x, y, width, height } = (value ?? {}) as Clip;
  if (![x, y, width, height].every((n) => typeof n === "number" && Number.isFinite(n)) || width <= 0 || height <= 0) {
    throw invalid("clip needs { x, y, width, height } in CSS pixels.");
  }
  return { x, y, width, height };
}

/** The whole view at one pixel per CSS pixel (a Retina screen's twice that shows the model no more); a clip at full detail. */
export async function screenshot(page: Page, path: string, clip?: Clip): Promise<void> {
  await page.screenshot({ timeout: READ_MS, type: "jpeg", quality: 85, path, scale: clip ? "device" : "css", ...(clip ? { clip } : {}) });
}
