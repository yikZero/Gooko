// What is opened with Gooko outside its window. `gooko://` links: from a browser, Raycast, another app, a note. Any web
// page can open one, so a link only ever shows something: a pairing is confirmed in the window, a task or an assistant is
// opened, and a new task is written into its dialog and never started. And files dropped on the Dock icon, for a new task.
import fs from "node:fs";
import path from "node:path";
import { parseGookoUri } from "../../../src/shared/gooko-uri.ts";
import type { LocalFile, NewTaskAsk, SafePairLink } from "../src/clientTypes.ts";

/**
 * Holds what was asked for last until there is a server: connecting to one starts over what the window is to show. The
 * app may still be starting, or not be paired yet.
 */
export function oncePaired(paired: () => boolean) {
  let asked: (() => void) | undefined;
  const openAsked = (): void => {
    if (!asked || !paired()) return;
    const open = asked;
    asked = undefined;
    open();
  };
  return {
    openAsked,
    ask(open: () => void): void {
      asked = open;
      openAsked();
    },
  };
}

/** Files dropped together come one by one. */
const DROP_SETTLE_MS = 100;

function localFile(file: string): LocalFile | undefined {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  return stat?.isFile() ? { path: file, name: path.basename(file), size: stat.size, type: "" } : undefined;
}

export interface AppLinksDeps {
  app: { on(event: "open-url" | "open-file", listener: (event: { preventDefault(): void }, what: string) => void): unknown };
  paired: () => boolean;
  parsePairing: (raw: string) => SafePairLink | undefined;
  openPairLink: (link: SafePairLink) => void;
  openConversation: (conversationId: string) => void;
  openNewTask: (task: NewTaskAsk) => void;
  /** Shows the window as it is: what was asked for waits. */
  reveal: () => void;
}

/** Made before the app is ready: the link that starts it comes right after. */
export function createAppLinks(deps: AppLinksDeps) {
  const { ask, openAsked } = oncePaired(deps.paired);
  const show = (open: () => void): void => {
    ask(open);
    if (!deps.paired()) deps.reveal();
  };
  /** Whether `raw` is a link the app opens. */
  function open(raw: string): boolean {
    const pairing = deps.parsePairing(raw);
    if (pairing) {
      deps.openPairLink(pairing);
      return true;
    }
    const link = parseGookoUri(raw);
    if (link?.kind === "task" || link?.kind === "assistant") show(() => deps.openConversation(link.id));
    else if (link?.kind === "new") {
      const { kind: _kind, ...task } = link;
      show(() => deps.openNewTask(task));
    } else return false;
    return true;
  }
  deps.app.on("open-url", (event, url) => {
    event.preventDefault();
    open(url);
  });
  let dropped: LocalFile[] = [];
  let settle: NodeJS.Timeout | undefined;
  deps.app.on("open-file", (event, file) => {
    event.preventDefault();
    const found = localFile(file);
    if (found) dropped.push(found);
    clearTimeout(settle);
    settle = setTimeout(() => {
      const files = dropped;
      dropped = [];
      if (files.length > 0) show(() => deps.openNewTask({ prompt: "", files }));
    }, DROP_SETTLE_MS);
  });
  return { openAsked, openFrom: (argv: readonly string[]): boolean => argv.some(open) };
}
