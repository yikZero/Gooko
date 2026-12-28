// docs/tools.md, held for every tool the bridge registers: how tools and their fields are named, that each field says
// what it is, and that a person reads words for a call and never a tool's name.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { BROWSER_TOOLS } from "../src/browser-tools.ts";
import { OLD_TOOL_NAMES, renamedTool } from "../src/shared/renamed-tools.ts";
import { describeToolStep } from "../src/shared/tool-step.ts";
import STEP_RULES from "../src/shared/tool-steps.json" with { type: "json" };
import { AUDIENCES, inspectBridge, LAUNCH } from "./bridge-tools.ts";

/** What a tool may start with. A tool that needs another verb adds it here, when none of these says it. */
const VERBS = new Set([
  // The ones that mean the same everywhere (docs/tools.md says what).
  ...["list", "get", "save", "create", "update", "delete", "set", "add", "start", "stop", "run", "send", "request"],
  // What a person would call it, where none of those says it.
  ...["ask", "close", "dismiss", "draw", "follow", "mark", "note", "notify", "read", "recall", "report", "suggest", "unfollow"],
]);
/** The same action elsewhere: in the managed browser, on this computer's screen, on another computer of the person's. */
const PLACES = new Set(["browser", "computer", "machine"]);
/** One word for each thing: what a tool says instead of the others. */
const OTHER_WORDS: Readonly<Record<string, string>> = { session: "task", routine: "schedule", digest: "get_…", owner: "user" };
const DURATION = /(^|_)(timeout|wait|duration|delay|interval|alert|ttl)(_|$)/;
const UNIT = /_(ms|seconds|minutes|hours|days)$/;

/**
 * What does not follow a rule, and why. The list only gets shorter: one that is not needed any more fails too. A new
 * tool follows the rules instead.
 */
const EXCEPTIONS: Readonly<Record<string, string>> = {
  "subagent: verb": "the word for it in every agent product; it does one thing",
  "wrap_up: verb": "a phrasal verb",
  "wrap_up: words": "its call is not shown: the apps draw its line under the reply",
  "bash: verb": "Pi's tool, with a description for people",
  "bash.timeout: unit": "Pi's field",
  "machine_bash.timeout: unit": "as Pi's bash has it",
  "machine_edit.edits.newText: case": "as Pi's edit has it",
  "machine_edit.edits.oldText: case": "as Pi's edit has it",
};

interface Schema {
  readonly description?: string;
  readonly properties?: Readonly<Record<string, Schema>>;
  readonly items?: Schema;
  readonly anyOf?: readonly Schema[];
}

interface Field {
  readonly path: string;
  readonly name: string;
  readonly schema: Schema;
}

/** Every field of a tool's parameters, those of its lists and objects included. */
function fieldsOf(schema: Schema, path = ""): Field[] {
  return [
    ...Object.entries(schema.properties ?? {}).flatMap(([name, field]) => [
      { path: `${path}${name}`, name, schema: field },
      ...fieldsOf(field, `${path}${name}.`),
    ]),
    ...(schema.items ? fieldsOf(schema.items, path) : []),
    ...(schema.anyOf ?? []).flatMap((option) => fieldsOf(option, path)),
  ];
}

const tools = AUDIENCES.flatMap((audience) => [...inspectBridge(LAUNCH[audience]).tools.values()]);
const names = new Set(tools.map((tool) => tool.name));
/** A word in `name` that has another one in tools (`sessions` for `tasks`), said as a problem. */
const wrongWord = (name: string) => {
  const word = name
    .split("_")
    .map((part) => part.replace(/s$/, ""))
    .find((part) => Object.hasOwn(OTHER_WORDS, part));
  return word && `"${word}" is "${OTHER_WORDS[word]}" in a tool`;
};

function* problemsOfField(tool: string, { path, name }: Pick<Field, "path" | "name">, thing: string): Generator<[string, string]> {
  const at = `${tool}.${path}`;
  if (!/^[a-z][a-z0-9]*(_[a-z0-9]+)*$/.test(name)) yield [`${at}: case`, "a field is snake_case"];
  const word = wrongWord(name);
  if (word) yield [`${at}: word`, word];
  if (DURATION.test(name) && !UNIT.test(name)) yield [`${at}: unit`, "a length of time ends with its unit: timeout_seconds"];
  if (name === thing) yield [`${at}: own`, `the thing a tool is about is "id" (or its "name" or "url"), not "${name}"`];
}

function* problems(): Generator<[string, string]> {
  for (const { name, description, parameters } of tools) {
    const [first = "", ...rest] = name.split("_");
    const [verb = "", ...thing] = PLACES.has(first) ? rest : [first, ...rest];
    if (!/^[a-z]+(_[a-z]+)*$/.test(name) || name.length > 64) yield [`${name}: name`, "a name is snake_case, at most 64 characters"];
    if (!PLACES.has(first) && !VERBS.has(verb)) yield [`${name}: verb`, "a name starts with a verb: one of VERBS, or a new one there"];
    const word = wrongWord(name);
    if (word) yield [`${name}: word`, word];
    if (!description?.trim()) yield [`${name}: description`, "a tool says what it does"];
    // create_task, list_tasks, send_to_task: "task".
    const noun = thing
      .filter((part) => part !== "to")
      .join("_")
      .replace(/s$/, "");
    for (const field of fieldsOf(parameters as Schema)) {
      yield* problemsOfField(name, field, noun);
      if (!field.schema.description?.trim()) yield [`${name}.${field.path}: description`, "a field says what it is"];
    }
    if (describeToolStep(name, {}).verb === "tool") yield [`${name}: words`, "a person reads its bare name: give it a row in src/shared/tool-steps.json"];
  }
  // The browser's own tools go through browser_call; their parameters are told to the model as text.
  for (const { name, params } of BROWSER_TOOLS) for (const field of Object.keys(params)) yield* problemsOfField(name, { path: field, name: field }, "");
}

test("every tool follows docs/tools.md", () => {
  const found = new Map(problems());
  assert.deepEqual(
    [...found].flatMap(([key, why]) => (Object.hasOwn(EXCEPTIONS, key) ? [] : [`${key} (${why})`])),
    [],
  );
  assert.deepEqual(
    Object.keys(EXCEPTIONS).filter((key) => !found.has(key)),
    [],
    "exceptions no tool needs any more: take them off the list",
  );
});

test("both apps have words in both languages, running and done, for what every tool does", () => {
  const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const desktop = ["en", "zh-CN"].map((language) => {
    const words = JSON.parse(read(`apps/desktop/src/locales/${language}.json`)) as Record<string, string>;
    return { where: `desktop ${language}`, has: (verb: string, tense: string) => Boolean(words[`chat.step.${tense}.${verb}`]) };
  });
  const ios = ["en", "zh-Hans"].map((language) => {
    const words = read(`apps/ios/Gooko/Resources/${language}.lproj/Localizable.strings`);
    return { where: `iOS ${language}`, has: (verb: string, tense: string) => words.includes(`"tool.verb.${verb}.${tense}" = "`) };
  });
  const verbs = new Set([
    ...Object.values(STEP_RULES as Record<string, { verb: string; forms?: { verb?: string }[] }>).flatMap((rule) => [
      rule.verb,
      ...(rule.forms ?? []).flatMap((form) => form.verb ?? []),
    ]),
    ...tools.map((tool) => describeToolStep(tool.name, {}).verb),
  ]);
  // `say` shows what a command says of itself, and `tool` the bare name of one without words (held by the test above).
  for (const wordless of ["say", "tool"]) verbs.delete(wordless);
  const missing = [...verbs].flatMap((verb) =>
    [...desktop, ...ios].flatMap(({ where, has }) => ["running", "done"].flatMap((tense) => (has(verb, tense) ? [] : [`${verb}, ${tense}: ${where}`]))),
  );
  assert.deepEqual(missing, []);
});

test("a tool that was renamed leads to one there is, and its old name is not used again", () => {
  for (const old of OLD_TOOL_NAMES) {
    assert.ok(names.has(renamedTool(old)!), `${old} leads to ${renamedTool(old)}, which is no tool`);
    assert.ok(!names.has(old), `${old} is the old name of ${renamedTool(old)}: a call in an old conversation would be read as the new tool's`);
    assert.notEqual(describeToolStep(old, {}).verb, "tool", `${old}: an old conversation shows its bare name`);
  }
});
