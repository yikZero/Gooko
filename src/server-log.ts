// The server's log (server/logs/gooko.log): what the process prints, which launchd or systemd appends to that file.
// Every line of it has the form of src/log.ts, and the file stays small enough to read. Only src/main.ts sets this up.
import { appendFileSync, closeSync, fstatSync, openSync, readSync, statSync, truncateSync } from "node:fs";
import { format } from "node:util";
import { contain } from "./contain.ts";
import { log } from "./log.ts";

const MAX_BYTES = 20 * 2 ** 20;
/** What stays of a log that grew past that: its newest part, some weeks of a busy server. */
const KEEP_BYTES = 5 * 2 ** 20;
const LOOK_EVERY_MS = 3_600_000;

/** From here on, what a package prints is a line of the log like the server's own. */
export function logConsole(): void {
  console.log = console.info = (...args: unknown[]) => log.info("console", format(...args));
  console.warn = (...args: unknown[]) => log.warn("console", format(...args));
  console.error = (...args: unknown[]) => log.error("console", format(...args));
}

/** The newest whole lines of a log, at most so many bytes of it. */
export function newestLines(file: string, bytes: number): Buffer {
  const fd = openSync(file, "r");
  try {
    const { size } = fstatSync(fd);
    const newest = Buffer.alloc(Math.min(size, bytes));
    readSync(fd, newest, 0, newest.length, size - newest.length);
    // The first line is likely cut.
    return size > bytes ? newest.subarray(newest.indexOf("\n") + 1) : newest;
  } finally {
    closeSync(fd);
  }
}

/** Cuts a log that is too long down to its newest lines, in the same file: its writers append, so they go on after them. */
export function trimLog(file: string, max = MAX_BYTES, keep = KEEP_BYTES): boolean {
  if (statSync(file).size <= max) return false;
  const newest = newestLines(file, keep);
  truncateSync(file, 0);
  appendFileSync(file, newest);
  return true;
}

/** Whether this process prints into `file`: one started in a terminal leaves the service's log alone. */
function printsInto(file: string): boolean {
  const log = statSync(file, { throwIfNoEntry: false });
  return log !== undefined && [1, 2].some((fd) => fstatSync(fd).ino === log.ino && fstatSync(fd).dev === log.dev);
}

/** Looks now and every hour. */
export function keepLogSmall(file: string): void {
  const look = () =>
    contain("server", "cutting the log", () => {
      if (printsInto(file) && trimLog(file)) log.info("server", "the log had grown long: its older part is gone");
    });
  look();
  setInterval(look, LOOK_EVERY_MS).unref();
}
