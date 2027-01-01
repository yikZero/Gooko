// Several finished steps as one line: how many of each kind there were ("Edited 2 files, ran 3 commands"). The iPhone
// counts the same way (apps/ios/Gooko/Features/Chat/List/ChatStepsTally.swift); test/fixtures/steps-tally.json holds
// both to it. It says only what is certain: a file changed three times is one file, one whose change failed is none,
// and a call that fits no kind is one of the others.
import type { Translate } from "./i18n.ts";
import type { ToolStep } from "./turnWork.ts";

/** In the order they are said, whatever came first: what was changed, what was run, what was looked at. */
const KINDS = ["edit", "command", "browser", "computer", "integration", "read", "search"] as const;
type Kind = (typeof KINDS)[number];
/** More kinds than this are among the others. */
const MAX_KINDS = 3;

const WORDS = {
  edit: "chat.step.did.edit",
  command: "chat.step.did.command",
  browser: "chat.step.did.browser",
  computer: "chat.step.did.computer",
  integration: "chat.step.did.integration",
  read: "chat.step.did.read",
  search: "chat.step.did.search",
} as const satisfies Record<Kind, string>;

/** A file by the path a call was given, on the computer it named. Written another way (`./a.ts`) it is the same file. */
interface StepFile {
  readonly id: string;
  readonly name: string;
  /** Where the path starts: "/", "~", ".." or "" for the folder the call ran in. */
  readonly start: string;
}

function fileOf(path: string, machine = ""): StepFile {
  const isRooted = path.startsWith("/");
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    const last = parts.at(-1);
    if (part === ".." && last !== undefined && last !== ".." && last !== "~") parts.pop();
    else if (part !== ".." || !isRooted) parts.push(part);
  }
  const start = isRooted ? "/" : parts[0] === "~" || parts[0] === ".." ? parts[0] : "";
  return { id: JSON.stringify([machine, start, ...parts]), name: JSON.stringify([machine, parts.at(-1)]), start };
}

/** What a call was given to work on. A label words it, and cuts a path to its last two names. */
function givenTo(args: unknown): "command" | StepFile | undefined {
  if (typeof args === "string") return "command";
  const text = (...keys: readonly string[]) => {
    for (const key of keys) {
      const value: unknown = args && typeof args === "object" ? Reflect.get(args, key) : undefined;
      if (typeof value === "string" && value.trim()) return value.trim();
    }
    return undefined;
  };
  if (text("command", "cmd") !== undefined) return "command";
  const path = text("path", "file_path", "filePath", "file");
  return path === undefined ? undefined : fileOf(path, text("machine"));
}

function kindOf({ label, args }: ToolStep): Kind | undefined {
  const given = givenTo(args);
  switch (label.verb) {
    // A command is one whatever it is worded as: by its description, or as the file it reads. Other calls are given one
    // without running it, such as the settings of an integration.
    case "say":
    case "startJob":
      return given === "command" ? "command" : undefined;
    case "run":
    case "script":
      return "command";
    // Without a path it is no file: a note, or an edit the server could not name.
    case "edit":
    case "write":
      return given === "command" ? "command" : given && "edit";
    case "read":
      return given === "command" ? "command" : given && "read";
    case "search":
    case "list":
      return given === "command" ? "command" : "search";
    case "browser":
      return "browser";
    case "computer":
      return "computer";
    case "mcp":
      return label.activity === "search" ? "search" : "integration";
    default:
      return undefined;
  }
}

/** The words for the calls of one kind, and how many of them those stand for. */
function count(t: Translate, kind: Kind, steps: readonly ToolStep[]): { words: string; calls: number } | undefined {
  if (kind !== "edit" && kind !== "read") return { words: t(WORDS[kind], { count: steps.length }), calls: steps.length };
  const fileIn = (step: ToolStep) => givenTo(step.args) as StepFile;
  // Only where the call went through; one that did not is another step, unless the same file did later.
  const worked = steps.filter((step) => step.status === "success" && !step.interrupted);
  const files = new Map(worked.map((step) => [fileIn(step).id, fileIn(step)]));
  if (files.size === 0) return undefined;
  // `/app/src/a.ts` and `src/a.ts` may be one: where the second begins is not known here. Then how often, not how many.
  const starts = Map.groupBy(files.values(), (file) => file.name);
  if ([...starts.values()].some((same) => new Set(same.map((file) => file.start)).size > 1)) {
    return { words: t(kind === "edit" ? "chat.step.did.editTimes" : "chat.step.did.readTimes", { count: worked.length }), calls: worked.length };
  }
  return { words: t(WORDS[kind], { count: files.size }), calls: steps.filter((step) => files.has(fileIn(step).id)).length };
}

/** The line for `steps`. Undefined when nothing but others is left to count: then the first by its own words, and how many they are. */
export function tallyWords(t: Translate, steps: readonly ToolStep[]): string | undefined {
  const byKind = Map.groupBy(steps, kindOf);
  const said = KINDS.flatMap((kind) => count(t, kind, byKind.get(kind) ?? []) ?? []).filter(({ calls }) => calls > 0);
  if (said.length === 0) return undefined;
  const shown = said.slice(0, MAX_KINDS);
  const others = steps.length - shown.reduce((sum, { calls }) => sum + calls, 0);
  const words = [...shown.map((kind) => kind.words), ...(others > 0 ? [t("chat.step.did.other", { count: others })] : [])].join(t("common.factJoin"));
  return words.charAt(0).toUpperCase() + words.slice(1);
}
