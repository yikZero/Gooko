// PROTOTYPE (branch desktop-steps-hierarchy): the steps of a turn in three layers, for the variants A, B and C.
// What was said and the steps that came of it are one group; the step it is on is the last row of the last group.
import { groupStepRuns, visibleSteps } from "../toolSummary.ts";
import type { ProcessStep, TurnSegment } from "../turnAssembly.ts";
import { foldThoughts } from "../turnFolding.ts";

export type ToolStep = Extract<ProcessStep, { kind: "tool" }>;
type Thought = Extract<ProcessStep, { kind: "thinking" }>;
type Words = Extract<TurnSegment, { kind: "text" }>;

/** One line of work: a step, or the same kind of step several times in a row. */
export interface WorkRow {
  readonly key: string;
  readonly steps: readonly ProcessStep[];
}
/** One thing said, and the steps that came after it. The first group of a turn may have no words. */
export interface WorkGroup {
  readonly key: string;
  readonly words?: Words;
  readonly rows: readonly WorkRow[];
}

const isTool = (step: ProcessStep | undefined): step is ToolStep => step?.kind === "tool";

export const isRunning = (row: WorkRow): boolean => row.steps.some((step) => isTool(step) && step.status === "running");

/** A thought goes to the step it led to, also across the words said in between: that step's details open with it. */
function carryThoughts(groups: { key: string; words?: Words; steps: ProcessStep[] }[]): void {
  for (let at = 0; at < groups.length - 1; at++) {
    const from = groups[at]!;
    const last = from.steps.at(-1);
    const to = groups[at + 1]!;
    const first = to.steps[0];
    if (last?.kind !== "thinking" || last.streaming || !isTool(first)) continue;
    from.steps = from.steps.slice(0, -1);
    const own = first.thought;
    const duration = (last.duration ?? 0) + (own?.duration ?? 0);
    const text = own ? `${last.text.trim()}\n\n${own.text}` : last.text.trim();
    to.steps = [{ ...first, thought: { text, ...(duration > 0 ? { duration } : {}) } }, ...to.steps.slice(1)];
  }
}

export function workGroups(segments: readonly TurnSegment[]): WorkGroup[] {
  const groups: { key: string; words?: Words; steps: ProcessStep[] }[] = [];
  for (const seg of segments) {
    if (seg.kind === "text") groups.push({ key: seg.key, words: seg, steps: [] });
    else if (groups.length === 0) groups.push({ key: seg.key, steps: foldThoughts(seg.steps) as ProcessStep[] });
    else groups.at(-1)!.steps = foldThoughts([...groups.at(-1)!.steps, ...seg.steps]) as ProcessStep[];
  }
  carryThoughts(groups);
  // Nothing is left of one that was only the thought before the first words.
  const filled = groups.filter(({ words, steps }, at) => words || steps.length > 0 || at === groups.length - 1);
  return filled.map(({ key, words, steps }) => {
    const shown = visibleSteps(steps, (step) => isTool(step) && step.status === "success" && !step.thought && !step.images && step.label.minor === true);
    // One that still runs joins its kind at once: the list never gets shorter when it is done.
    const runs = groupStepRuns(shown, (step) => (isTool(step) && step.status !== "error" ? step.label.group : undefined));
    return { key, words, rows: runs.map(({ items }) => ({ key: items[0]!.key, steps: items })) };
  });
}

/** Longer than this without a step, and the line says that it thinks; for less the step before stays. */
const THINKS_AFTER_MS = 2000;

/** Since when nothing runs; undefined while something does. */
function idleSince(rows: readonly WorkRow[]): number | undefined {
  const last = rows.at(-1)?.steps.at(-1);
  if (!last || rows.some(isRunning)) return undefined;
  if (last.kind === "thinking") return last.startedAt;
  return isTool(last) && last.startedAt !== undefined ? last.startedAt + (last.duration ?? 0) : undefined;
}

export interface NowAt {
  /** Every row of the group but what it only thinks. */
  readonly rows: readonly WorkRow[];
  /** It thinks, and has for a while: the line says so. `text`: what it has thought so far. */
  readonly thinks?: { readonly key: string; readonly since: number; readonly text: string };
}

/** The last group at work: its rows, and whether its line is a step or that it thinks. */
export function nowAt(group: WorkGroup | undefined, now: number): NowAt {
  const all = group?.rows ?? [];
  const last = all.at(-1)?.steps[0];
  const thought: Thought | undefined = last?.kind === "thinking" ? last : undefined;
  const rows = thought ? all.slice(0, -1) : all;
  const since = idleSince(all);
  if (since === undefined || (rows.length > 0 && now - since < THINKS_AFTER_MS)) return { rows };
  return { rows, thinks: { key: thought?.key ?? "idle", since, text: thought?.text.trim() ?? "" } };
}

/** A step of another program, in words a person knows: who was asked and for what, without the name of the tool. */
export function integrationWords(step: ToolStep, zh: boolean): string | undefined {
  if (step.label.verb !== "mcp") return undefined;
  const [server = "", tool = ""] = (step.label.subject ?? "").split(/ [^\w\s] /);
  const asked = step.label.target ? (zh ? `「${step.label.target}」` : ` “${step.label.target}”`) : "";
  if (/\bsearch\b|\bquery\b|\bfind\b/.test(tool)) return zh ? `用 ${server} 搜索${asked}` : `Searched ${server} for${asked}`;
  if (/\bfetch\b|\bread\b|\bget\b/.test(tool)) return zh ? `用 ${server} 读取${asked}` : `Read with ${server}${asked}`;
  return zh ? `使用 ${server}${asked}` : `Used ${server}${asked}`;
}

type Kind = "edit" | "command" | "integration" | "read" | "search";
const KINDS: readonly Kind[] = ["edit", "command", "integration", "read", "search"];
const MAX_KINDS = 3;

function kindOf(step: ToolStep): Kind | undefined {
  if (step.name === "bash" || step.name === "start_job") return "command";
  const { verb } = step.label;
  if (verb === "edit" || verb === "write") return "edit";
  if (verb === "read") return "read";
  if (verb === "search" || verb === "list") return "search";
  if (verb === "mcp") return /search/.test(step.label.subject ?? "") ? "search" : "integration";
  return undefined;
}

const WORDS: Readonly<Record<Kind, (n: number, zh: boolean) => string>> = {
  edit: (n, zh) => (zh ? `改了 ${n} 个文件` : `edited ${n} file${n === 1 ? "" : "s"}`),
  command: (n, zh) => (zh ? `运行 ${n} 条命令` : `ran ${n} command${n === 1 ? "" : "s"}`),
  integration: (n, zh) => (zh ? `调用集成 ${n} 次` : `${n} integration call${n === 1 ? "" : "s"}`),
  read: (n, zh) => (zh ? `读取 ${n} 个文件` : `read ${n} file${n === 1 ? "" : "s"}`),
  search: (n, zh) => (zh ? `查找 ${n} 次` : `${n} search${n === 1 ? "" : "es"}`),
};

/** Several steps as one line, by kind, in the iPhone's words and order (`ChatStepsTally`). */
export function tallyWords(rows: readonly WorkRow[], zh: boolean): string {
  const tools = rows.flatMap((row) => row.steps.filter(isTool));
  const byKind = new Map<Kind, ToolStep[]>();
  for (const step of tools) {
    const kind = kindOf(step);
    if (kind) byKind.set(kind, [...(byKind.get(kind) ?? []), step]);
  }
  const files = (kind: Kind, steps: readonly ToolStep[]) =>
    kind === "edit" || kind === "read" ? new Set(steps.map((step) => step.label.target ?? step.key)).size : steps.length;
  const said = KINDS.filter((kind) => byKind.has(kind)).slice(0, MAX_KINDS);
  const others = tools.length - said.reduce((sum, kind) => sum + byKind.get(kind)!.length, 0);
  const parts = said.map((kind) => WORDS[kind](files(kind, byKind.get(kind)!), zh));
  if (others > 0) parts.push(zh ? `其他 ${others} 步` : `${others} other step${others === 1 ? "" : "s"}`);
  const words = parts.join(zh ? "，" : ", ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}
