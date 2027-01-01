// Several steps as one line: how many of each kind there were ("Edited 2 files, ran 3 commands"). Which kind a step is,
// and which file it is of, the server says (src/shared/step-kind.ts). It says only what is certain: a file changed three
// times is one file, and one whose change failed is none. test/fixtures/steps-line.json has the cases.
import type { StepKind } from "../../../src/shared/step-kind.ts";
import type { Translate } from "./i18n.ts";
import type { ToolStep } from "./turnWork.ts";

/** In the order they are said, whatever came first: what was changed, what was run, what was looked at. */
const KINDS = ["edit", "command", "browser", "computer", "integration", "read", "search"] as const satisfies readonly StepKind[];
/** The line is no list: what else there was, it opens on. */
const MAX_KINDS = 2;

const WORDS = {
  edit: "chat.step.did.edit",
  command: "chat.step.did.command",
  browser: "chat.step.did.browser",
  computer: "chat.step.did.computer",
  integration: "chat.step.did.integration",
  read: "chat.step.did.read",
  search: "chat.step.did.search",
} as const satisfies Record<StepKind, string>;

/** How many of a kind. Of files, those the calls went through for. */
function countOf(kind: StepKind, steps: readonly ToolStep[]): number {
  if (kind !== "edit" && kind !== "read") return steps.length;
  return new Set(steps.flatMap(({ status, file }) => (status === "success" && file ? [file] : []))).size;
}

/** The line for `steps`. Undefined when they are of no kind that is counted, or nothing came of them. */
export function tallyWords(t: Translate, steps: readonly ToolStep[]): string | undefined {
  const byKind = Map.groupBy(steps, ({ counts }) => counts);
  const said = KINDS.flatMap((kind) => {
    const count = countOf(kind, byKind.get(kind) ?? []);
    return count > 0 ? [t(WORDS[kind], { count })] : [];
  });
  if (said.length === 0) return undefined;
  const words = said.slice(0, MAX_KINDS).join(t("common.factJoin"));
  return words.charAt(0).toUpperCase() + words.slice(1);
}
