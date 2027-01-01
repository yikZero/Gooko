// How a process step is worded: a verb and what it acted on, and what a described command also does that the owner
// should notice (deleting files, pushing…).
import { cut } from "../../../../src/shared/message-format.ts";
import type { ShellRisk } from "../../../../src/shared/shell-steps.ts";
import type { StepRef, StepVerb, ToolStep, ToolStepLabel } from "../../../../src/shared/tool-step.ts";
import type { PlainMessageKey, Translate } from "../i18n.ts";

type T = Translate;

type Verb = Exclude<StepVerb, "say">;
type BareVerb =
  | "requestUpdate"
  | "followPr"
  | "unfollowPr"
  | "designAvatars"
  | "listRoutines"
  | "listTasks"
  | "waitJobs"
  | "closeTask"
  | "dismissSuggestion"
  | "updateUserContext"
  | "listSecrets"
  | "listMcp"
  | "listReminders"
  | "deleteReminder"
  | "listEvents"
  | "deleteEvent"
  | "listShortcuts"
  | "listActions";
type TargetVerb = Exclude<Verb, BareVerb>;

const BARE_VERBS = new Set<string>([
  "requestUpdate",
  "followPr",
  "unfollowPr",
  "designAvatars",
  "listRoutines",
  "listTasks",
  "waitJobs",
  "closeTask",
  "dismissSuggestion",
  "updateUserContext",
  "listSecrets",
  "listMcp",
  "listReminders",
  "deleteReminder",
  "listEvents",
  "deleteEvent",
  "listShortcuts",
  "listActions",
]);
const isBareVerb = (verb: Verb): verb is BareVerb => BARE_VERBS.has(verb);

/** The wording of a step's verb: in progress while it runs, done once it finished or failed. */
export function stepKey(verb: BareVerb, running: boolean): `chat.step.${"running" | "done"}.${BareVerb}`;
export function stepKey(verb: TargetVerb, running: boolean): `chat.step.${"running" | "done"}.${TargetVerb}`;
export function stepKey(verb: Verb, running: boolean): `chat.step.${"running" | "done"}.${Verb}`;
export function stepKey(verb: Verb, running: boolean): `chat.step.${"running" | "done"}.${Verb}` {
  return `chat.step.${running ? "running" : "done"}.${verb}`;
}

/** A verb with a plain target, as the merged rows say it ("Read a.ts, b.ts"), and where it was done. */
export function stepText(t: T, verb: StepVerb, target: string | undefined, running = false, where?: string): string {
  if (verb === "say") return target ?? "";
  if (where && target && (verb === "search" || verb === "run")) return t(`chat.step.${verb}In.${running ? "running" : "done"}`, { where, target });
  const key = stepKey(verb, running);
  const own = isBareVerb(verb) ? t(stepKey(verb, running)) : t(stepKey(verb, running), { target: target ?? "" });
  // A verb this app has no words for, from a server of another version, is said as any other tool's.
  const raw = own === key ? t(stepKey("tool", running), { target: target ?? "" }) : own;
  return raw.trim().replace(/[:：]$/, "");
}

const LISTS: ReadonlySet<StepVerb> = new Set(["read", "list", "search", "script"]);

/**
 * A step's own target. Reads, listings, searches and scripts list what they acted on joined by "、" (the server's
 * label, src/shared/tool-step.ts): said with the reader's joiner. Names and commands stay as written.
 */
export function listedTarget(t: T, label: ToolStepLabel): string {
  const raw = label.target ?? "";
  return !label.ref && !label.quote && LISTS.has(label.verb) ? raw.replaceAll("、", t("common.listJoin")) : raw;
}

/** Where steps were done, each place once, said with the reader's joiner; "" when one of them does not say. */
export const stepPlaces = (t: T, labels: readonly ToolStepLabel[]): string =>
  labels.every((label) => label.where) ? [...new Set(labels.flatMap((label) => label.where!.split("、")))].join(t("common.listJoin")) : "";

/** Names the client knows for the ids a tool was given, by kind. */
export type StepNames = Partial<Record<StepRef, Readonly<Record<string, string>>>>;

/** The names behind the ids tools are given: session and assistant titles, project names. */
export function stepNamesOf(
  conversations: readonly { id: string; title: string }[],
  assistants: readonly { id: string; name: string }[],
  projects: readonly { id: string; title: string }[],
): StepNames {
  const titles = Object.fromEntries(conversations.map((c) => [c.id, c.title]));
  return {
    session: titles,
    // "main" is the person's own Gooko; it is a conversation, not an entry of the assistants list.
    assistant: { ...(titles.main ? { main: titles.main } : {}), ...Object.fromEntries(assistants.map((a) => [a.id, a.name])) },
    project: Object.fromEntries(projects.map((p) => [p.id, p.title])),
  };
}

/** The most of a target that a line says. */
const MAX_TARGET = 60;

/** What the step acted on: an id as the name the client knows, names quoted, cut to `MAX_TARGET`. */
export function stepTarget(t: T, label: ToolStepLabel, names: StepNames = {}): string {
  const raw = listedTarget(t, label);
  const name = cut((label.ref && names[label.ref]?.[raw]) || raw, MAX_TARGET);
  if (!name) return label.subject ?? "";
  if (label.quote) return label.subject ? t("chat.step.named", { subject: label.subject, name }) : t("chat.step.quote", { name });
  return label.subject ? `${label.subject} ${name}` : name;
}

const RISK_KEY: Record<ShellRisk, PlainMessageKey> = {
  delete: "chat.step.risk.delete",
  kill: "chat.step.risk.kill",
  push: "chat.step.risk.push",
  discard: "chat.step.risk.discard",
  github: "chat.step.risk.github",
  publish: "chat.step.risk.publish",
  admin: "chat.step.risk.admin",
  system: "chat.step.risk.system",
};

/** `activity`: as the server sends it with every step. */
type Worded = ToolStepLabel & { readonly activity?: ToolStep["activity"] };

/** Between an integration and its tool in the label of a call (`mcpTitle`, src/shared/gooko-steps.ts). */
const TOOL_OF = / \u00b7 /;

/**
 * A call to an integration, as what was done with it: "Searched Exa for “…”". The name of its tool says nothing to a
 * person who did not write it, so it stands only where no other word says what was done: "Called Slack: send message".
 */
function integrationText(t: T, label: Worded, running: boolean): string {
  const [server = "", tool] = (label.subject ?? "").split(TOOL_OF);
  const name = cut(label.target ?? "", MAX_TARGET);
  const target = name && t("chat.step.quote", { name });
  if (label.activity === "search") {
    if (target) return t(running ? "chat.step.service.searchingFor" : "chat.step.service.searchedFor", { server, target });
    return t(running ? "chat.step.service.searching" : "chat.step.service.searched", { server });
  }
  if (label.activity === "read" || label.activity === "web") {
    if (target) return t(running ? "chat.step.service.readingTarget" : "chat.step.service.readTarget", { server, target });
    return t(running ? "chat.step.service.reading" : "chat.step.service.read", { server });
  }
  const subject = tool ? t("chat.step.service.tool", { server, tool }) : server;
  return stepText(t, "mcp", stepTarget(t, { ...label, subject }), running);
}

/** A step's line. What it risks is said beside it (`notedRiskText`). */
export const labelText = (t: T, label: Worded, running = false, names: StepNames = {}): string =>
  label.verb === "mcp" ? integrationText(t, label, running) : stepText(t, label.verb, stepTarget(t, label, names), running, stepPlaces(t, [label]));

const riskWords = (t: T, risks: readonly ShellRisk[]): string[] =>
  // One that only a newer server knows is not said.
  risks.flatMap((risk) => (RISK_KEY[risk] ? [t(RISK_KEY[risk])] : []));

const notedRisks = (t: T, label: ToolStepLabel): string[] =>
  riskWords(
    t,
    (label.risks ?? []).filter((risk) => risk !== "kill"),
  );

/** A statement about the command, whether it is over or not: as verbs alone they read as something to click. */
function said(t: T, risks: readonly string[]): string {
  if (risks.length === 0) return "";
  const words = t("chat.step.risk.said", { risks: risks.join(t("common.listJoin")) });
  return words[0]!.toUpperCase() + words.slice(1);
}

/** All that a command does beside what its words say (deleting, pushing…), for its details; "" for none. */
export const riskText = (t: T, label: ToolStepLabel): string => said(t, riskWords(t, label.risks ?? []));

/** What its own words say it deletes: among other steps nothing else would. */
const DELETES: Partial<Record<StepVerb, PlainMessageKey>> = {
  deleteRoutine: "chat.step.risk.deleteRoutine",
  deleteSkill: "chat.step.risk.deleteSkill",
  deleteReminder: "chat.step.risk.deleteReminder",
  deleteEvent: "chat.step.risk.deleteEvent",
};

/**
 * What of it stands on the step's own line: what cannot be taken back, or reaches others. That a command ends a process
 * is only in its details: nearly always it is one that the same work started. A command without a description is its own
 * line (`git push origin main`) and says it already, unless it is too long to show whole.
 */
export function notedRiskText(t: T, label: ToolStepLabel): string {
  const isDescribed = label.verb === "say" || label.verb === "startJob";
  return isDescribed || (label.target?.length ?? 0) > MAX_TARGET ? said(t, notedRisks(t, label)) : "";
}

/** What several steps do that how many they are must not hide, each once. `named`: the step whose own words stand there. */
export function runRiskText(t: T, labels: readonly ToolStepLabel[], named?: ToolStepLabel): string {
  const key = named && DELETES[named.verb];
  const deleted = labels.flatMap((label) => DELETES[label.verb] ?? []).filter((each) => each !== key);
  return said(t, [...new Set([...deleted.map((each) => t(each)), ...labels.flatMap((label) => notedRisks(t, label))])]);
}
