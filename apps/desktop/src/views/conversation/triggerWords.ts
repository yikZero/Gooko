// How a wake-up's line is worded. What it says is the server's (src/shared/system-trigger.ts); this only puts it in the
// reader's language, as apps/ios/Gooko/Store/TriggerLine.swift does on iOS.
// Pure: the root tests import this file, so no `@/` alias here.

import type { InputDetails, RunResultCard } from "../../../../../src/protocol.ts";
import { lineFailed, type SystemTrigger, type TriggerLine } from "../../../../../src/shared/system-trigger.ts";
import type { Translate } from "../../i18n.ts";

/** A wake-up as a turn takes it in: a stored `trigger` entry, or the results handed back in a notice (`cards`). */
export interface TriggerView extends SystemTrigger {
  readonly lines?: readonly TriggerLine[];
  readonly details?: InputDetails;
  readonly cards?: readonly RunResultCard[];
}

/** What came back: over a reply how much of it, and by name where nothing else says which. Always what did not end well. */
function resultWords(line: Extract<TriggerLine, { label: "results" }>, t: Translate, named: boolean): string {
  const { of, count, name, errors = 0, stopped = 0 } = line;
  if (count > 1) {
    const said = named ? t("chat.triggerResultsNamed", { name, count }) : t(of === "tasks" ? "chat.triggerTasks" : "chat.triggerResults", { count });
    return errors + stopped > 0 ? t("chat.triggerResultsUnfinished", { line: said, count: errors + stopped }) : said;
  }
  if (of === "results") {
    return t(errors ? "chat.triggerAssistantFailed" : stopped ? "chat.triggerAssistantStopped" : "chat.triggerAssistant", { name });
  }
  if (named) return t(errors ? "chat.triggerTaskNamedFailed" : stopped ? "chat.triggerTaskNamedStopped" : "chat.triggerTaskNamed", { name });
  return t(errors ? "chat.triggerTaskFailed" : stopped ? "chat.triggerTaskStopped" : "chat.triggerTask");
}

function lineWords(line: TriggerLine, t: Translate, outcome: boolean): string {
  switch (line.label) {
    case "job": {
      const { name, code } = line;
      if (name === undefined) return t("chat.fromJobs");
      if (!outcome) return t("chat.triggerJob", { name });
      if (!line.failed) return t("chat.triggerJobEnded", { name });
      return code !== undefined ? t("chat.triggerJobFailedCode", { name, code }) : t("chat.triggerJobFailed", { name });
    }
    case "jobs":
      if (!outcome) return t("chat.triggerJobs", { count: line.count });
      return t(line.failed ? "chat.triggerJobsFailed" : "chat.triggerJobsEnded", { count: line.count });
    case "pr":
      return line.number !== undefined ? t("chat.triggerPrFollowNumber", { number: line.number }) : t("chat.fromPrFollow");
    case "prs":
      return t("chat.triggerPrFollowMany", { count: line.count });
    case "handover":
      return line.project ? t("chat.triggerTaskHandoverIn", { title: line.name, project: line.project }) : t("chat.triggerTaskHandover", { title: line.name });
    case "secret":
      return t("chat.triggerSecretAuthorized", { name: line.name });
    case "secret_cancelled":
      return t("chat.triggerSecretCancelled", { name: line.name });
    case "secrets":
      return t("chat.triggerSecretsUpdated", { count: line.count });
    case "results":
      return resultWords(line, t, outcome);
    case "named":
      return line.name;
  }
}

/** One wake-up's line, or what several say together. Without `outcome` it stands over a reply, which says how a command went and which task it is about. */
export function triggerWords(lines: readonly TriggerLine[], t: Translate, { outcome = true } = {}): string {
  return lines.map((line) => lineWords(line, t, outcome)).join(t("common.listJoin"));
}

/** What the wake-ups a turn began with say together: the server joined them on the last one. */
export function turnLines(triggers: readonly TriggerView[]): readonly TriggerLine[] {
  const last = triggers.at(-1);
  return last ? (last.lines ?? [last.line]) : [];
}

/** Whether one of them did not end well: marked with a dot. */
export const anyFailed = (lines: readonly TriggerLine[]): boolean => lines.some(lineFailed);
