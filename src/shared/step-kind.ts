// What a step counts as where several of them are told as one ("Edited 2 files, ran 3 commands"), and which file it is
// of. Worked out once, on the server, from the call's whole arguments and the folder it ran in: an app only adds up the
// steps it put together (apps/desktop/src/stepsTally.ts, apps/ios/Gooko/Features/Chat/List/ChatStepsTally.swift).
import type { ToolStep } from "./tool-step.ts";

export type StepKind = "edit" | "command" | "browser" | "computer" | "integration" | "read" | "search";

/** Where a path that does not say so itself begins. */
export interface StepPlace {
  readonly cwd?: string | undefined;
  /** What `~` is on this computer. */
  readonly home?: string | undefined;
}

/** A path as one and the same words for the same file: `./a.ts`, `src/../a.ts` and the whole path to it are one, told from the folder it ran in. */
function pathFrom(place: StepPlace, path: string): string {
  const whole = wholePath(path, place);
  const root = place.cwd && `${wholePath(place.cwd, {})}/`;
  return root && whole.startsWith(root) ? whole.slice(root.length) : whole;
}

function wholePath(path: string, { cwd, home }: StepPlace): string {
  const given = path.startsWith("~/") && home ? `${home}${path.slice(1)}` : path.startsWith("/") || path.startsWith("~") || !cwd ? path : `${cwd}/${path}`;
  const isRooted = given.startsWith("/");
  const parts: string[] = [];
  for (const part of given.split("/")) {
    if (part === "" || part === ".") continue;
    const last = parts.at(-1);
    if (part === ".." && last !== undefined && last !== ".." && last !== "~") parts.pop();
    else if (part !== ".." || !isRooted) parts.push(part);
  }
  return `${isRooted ? "/" : ""}${parts.join("/")}`;
}

/** A file on another computer: a path there begins in the home folder, which is not known here by its whole path. */
function pathOn(machine: string, path: string): string {
  const there = wholePath(path.replace(/^\/(?:Users|home)\/[^/]+(?=\/)/, "~"), { cwd: "~" });
  return `${machine}:${there}`;
}

/** What a call was given to work on: a command, or a file. A step's words cut a path to its last two names. */
function givenTo(args: unknown, place: StepPlace): { readonly command: true } | { readonly file: string } | undefined {
  if (typeof args === "string") return { command: true };
  const text = (...keys: readonly string[]) => {
    for (const key of keys) {
      const value: unknown = args && typeof args === "object" ? Reflect.get(args, key) : undefined;
      if (typeof value === "string" && value.trim()) return value.trim();
    }
    return undefined;
  };
  if (text("command", "cmd") !== undefined) return { command: true };
  const path = text("path", "file_path", "filePath", "file");
  if (path === undefined) return undefined;
  const machine = text("machine");
  return { file: machine === undefined ? pathFrom(place, path) : pathOn(machine, path) };
}

/** What the step counts as, and for an `edit` or a `read` the file. Nothing for what fits no kind. */
export function stepCounted(step: ToolStep, args: unknown, place: StepPlace): { readonly kind?: StepKind; readonly file?: string } {
  const given = givenTo(args, place);
  const isCommand = given !== undefined && "command" in given;
  switch (step.verb) {
    // A command is one whatever it is worded as: by its description, or as the file it reads. Other calls are given one
    // without running it, such as the settings of an integration.
    case "say":
    case "startJob":
      return isCommand ? { kind: "command" } : {};
    case "run":
    case "script":
      return { kind: "command" };
    // Without a path it is no file: a note, or an edit that could not be named.
    case "edit":
    case "write":
      return isCommand ? { kind: "command" } : given ? { kind: "edit", file: given.file } : {};
    case "read":
      return isCommand ? { kind: "command" } : given ? { kind: "read", file: given.file } : {};
    case "search":
    case "list":
      return { kind: isCommand ? "command" : "search" };
    case "browser":
    case "computer":
      return { kind: step.verb };
    case "mcp":
      return { kind: step.activity === "search" ? "search" : "integration" };
    default:
      return {};
  }
}
