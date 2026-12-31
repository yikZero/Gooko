// A line of the server's log (docs/log.md): `<time> LEVEL area: message name=value …`, made for a person who reads it and
// for a search. One event is one line; what does not fit in one (a stack) goes on in lines that begin with spaces.
import { Console } from "node:console";
import { inspect } from "node:util";
import { cut } from "./shared/message-format.ts";

/** Who says something. One word for one part, so that a search for it finds all of that part. */
export type LogArea =
  | "agent"
  | "computer"
  /** What was printed past this file, by a package. */
  | "console"
  | "conversation"
  | "export"
  | "files"
  | "github-app"
  | "inbox"
  | "job"
  | "mac-apps"
  | "mcp"
  | "memory"
  | "models"
  | "pairing"
  | "pr-follow"
  | "pr-look"
  | "project"
  | "push"
  | "request"
  | "routine"
  | "search"
  /** The process itself: its start and end, where it listens, its log. */
  | "server"
  | "session"
  | "settings"
  /** The main thread was busy with one thing (src/stalls.ts). */
  | "stall"
  | "task"
  | "update"
  | "vault";

type LogLevel = "INFO" | "WARN" | "ERROR";

/** `conversation` is the id of the one it is about. An `Error` also leaves its stack; one that is no surprise goes in as its message. */
export type LogFields = Readonly<Record<string, unknown>> & { readonly conversation?: string };

const MAX_CHARS = 2000;
const MAX_LONG_CHARS = 8000;

function inOneWord(value: unknown): string {
  const whole = value instanceof Error ? value.message : typeof value === "object" ? inspect(value, { breakLength: Infinity }) : String(value);
  const text = cut(whole, MAX_CHARS);
  return /^[^\s"=]+$/.test(text) ? text : JSON.stringify(text);
}

/** What of an error's own fields goes with its stack. Not all: a command's error has all it printed, which can hold a secret. */
const TELLING = ["code", "errno", "syscall", "status", "signal"];

/** An error's stack, those fields, and the same of what caused it. */
function stackOf(error: Error, causes = 5): string {
  const fields = TELLING.flatMap((name) => {
    const value = Reflect.get(error, name) as unknown;
    return typeof value === "string" || typeof value === "number" ? [` ${name}=${inOneWord(value)}`] : [];
  });
  const cause = error.cause instanceof Error && causes > 0 ? `\ncaused by ${stackOf(error.cause, causes - 1)}` : "";
  return cut(`${cut(error.stack ?? String(error), MAX_LONG_CHARS / 2)}${fields.length > 0 ? `\n  with${fields.join("")}` : ""}${cause}`, MAX_LONG_CHARS);
}

export function logLine(level: LogLevel, area: LogArea, message: string, fields: LogFields = {}, at = new Date()): string {
  const given = Object.entries(fields).filter(([, value]) => value !== undefined);
  const said = given.map(([name, value]) => ` ${name}=${inOneWord(value)}`).join("");
  const stacks = given.flatMap(([, value]) => (value instanceof Error ? [stackOf(value)] : []));
  const [first, ...more] = cut(message.trim(), MAX_LONG_CHARS).split("\n");
  return [`${at.toISOString()} ${level} ${area}: ${first}${said}`, ...more, ...stacks].join("\n").replace(/\r?\n/g, "\n    ");
}

// Unlike a write of our own, it lets a line go that cannot be written: a full disk must not end the server.
const out = new Console(process.stderr);

const say =
  (level: LogLevel) =>
  (area: LogArea, message: string, fields?: LogFields): void =>
    out.error(logLine(level, area, message, fields));

/** The server's log. `info`: what it did. `warn`: something failed that is tried again or can be done without. `error`: somebody lost something by it, or nobody foresaw it. */
export const log = { info: say("INFO"), warn: say("WARN"), error: say("ERROR") };

const START = /^\d{4}-\d\d-\d\dT[\d:.]+Z (INFO|WARN|ERROR) ([a-z-]+): /;
/** Printed past this file: by Node as it dies, or by a version from before the levels. */
const SOUNDS_WRONG = /error|fail|warn|exception|fatal|SIGTERM|exited|crash/i;

/** Of a log's lines, those that say what went wrong, whole, and when the server started and ended. */
export function problemLines(lines: readonly string[]): string[] {
  let keep = false;
  return lines.filter((line) => {
    const [, level, area] = START.exec(line) ?? [];
    if (level) keep = level !== "INFO" || area === "server";
    else if (!line.startsWith(" ")) keep = SOUNDS_WRONG.test(line);
    return keep;
  });
}
