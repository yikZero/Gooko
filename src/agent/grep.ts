// Pi's grep, for folders with something in them that may not be read. ripgrep ends with 2 then, also when it searched all
// the rest, and Pi 1.12.0 takes every 2 for a failed search: the matches are lost and the model gets all of ripgrep's
// errors, a line for each path, in full. How it searches and what it answers stay Pi's; only what it hears of the end of
// its ripgrep is put right here, through Node's own channel for new processes, because Pi has no option for it and ships
// the tool twice (its modules, and the minified bundle a packaged Gooko runs). docs/pi-reuse.md says when this can go.
import { AsyncLocalStorage } from "node:async_hooks";
import type { ChildProcess } from "node:child_process";
import { subscribe } from "node:diagnostics_channel";
import type { EventEmitter } from "node:events";
import { createGrepToolDefinition } from "@earendil-works/pi-coding-agent";
import { jsonLines } from "../jsonl.ts";
import { cut, safeSlice, safeTail } from "../shared/message-format.ts";

/** What a search says it could not read. */
interface Unread {
  count: number;
  /** The first of them, and why. */
  first: string;
}

/** The most of a failed search's error the model gets, and of the one path that is named, in characters. */
const ERROR_MAX = 2_000;
const PATH_MAX = 200;

/** The search a new process belongs to. */
const searches = new AsyncLocalStorage<Unread>();

subscribe("child_process", (message) => {
  const unread = searches.getStore();
  // Told of before it runs: Pi listens to it by the time this does.
  if (unread) queueMicrotask(() => listenFor(unread, (message as { process: ChildProcess }).process));
});

/** Takes the listeners of `event` away, and returns what calls them. */
function takeOver(emitter: EventEmitter, event: string): (...args: unknown[]) => void {
  const listeners = emitter.listeners(event);
  emitter.removeAllListeners(event);
  return (...args) => {
    for (const listener of listeners) listener.apply(emitter, args);
  };
}

function listenFor(unread: Unread, ripgrep: ChildProcess): void {
  if (!ripgrep.stderr) return;
  const tellError = takeOver(ripgrep.stderr, "data");
  const tellEnd = takeOver(ripgrep, "close");
  let error = "";
  const read = jsonLines((line) => {
    // Pi has a folder searched as `.`: this is about something in it, not about the folder or the search.
    if (line.startsWith("rg: ./") && /\(os error \d+\)$/.test(line)) {
      unread.count++;
      unread.first ||= line.slice("rg: ./".length);
      return;
    }
    error += `${line}\n`;
    // The reason is at the end, after the whole pattern.
    if (error.length > ERROR_MAX) error = `${safeSlice(error, 0, ERROR_MAX / 2)}\n…\n${safeTail(error, ERROR_MAX / 2)}`;
  });
  ripgrep.stderr.on("data", read);
  ripgrep.on("close", (code, signal) => {
    // A last line that was not ended.
    read("\n");
    // What makes a search fail (a pattern it cannot read) comes before it reads anything: this one went to its end.
    const searched = code === 2 && unread.count > 0;
    if (!searched) tellError(error);
    tellEnd(searched ? 0 : code, signal);
  });
}

export function createGrepTool(cwd: string): ReturnType<typeof createGrepToolDefinition> {
  const grep = createGrepToolDefinition(cwd);
  return {
    ...grep,
    async execute(...call) {
      const unread: Unread = { count: 0, first: "" };
      const result = await searches.run(unread, () => grep.execute(...call));
      if (unread.count === 0) return result;
      const paths = unread.count === 1 ? "1 path" : `${unread.count} paths`;
      const text = `[${paths} could not be read and so not searched. The first: ${cut(unread.first, PATH_MAX)}]`;
      return { ...result, content: [...result.content, { type: "text", text }] };
    },
  };
}
