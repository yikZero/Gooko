// Which of a task's pull requests the header and the details show, and what can be done about each. A server from before
// it listed them (`prs`) has the one of the branch the workspace is on, with the steps of the whole session.
import type { PrBadge, PrTone, SessionStep } from "../../../../../src/protocol.ts";
import { samePr } from "../../../../../src/shared/pr-address.ts";
import { badgeTone } from "../../../../../src/shared/pr-tone.ts";
import type { SessionInfo, SessionPr } from "../../../../../src/shared/rpc-results.ts";
import { stepsLeft } from "./sessionSteps.ts";

/** A task's pull requests, the open ones first. */
export function prsOf(data: SessionInfo | undefined): readonly SessionPr[] {
  if (data?.prs) return data.prs;
  const pr = data?.git?.pr;
  return data && pr
    ? [{ ...pr, tone: pr.tone ?? "open", followed: data.prFollow ?? false, steps: (data.steps ?? []).filter((step) => !ofTask(step)), next: data.next }]
    : [];
}

/** What the header says of them: the one to show, or that several are open; and what is known of each. */
export interface ShownPrs {
  readonly number: number;
  readonly url: string;
  readonly tone: PrTone;
  /** How many are open, when it is more than one. */
  readonly several?: number;
  /** All that is known of the one to show. */
  readonly live?: SessionPr;
  /** The ones to list, the open ones first; before the details are there, the one the badge names. */
  readonly all: readonly (Pick<SessionPr, "number" | "url" | "tone"> & { readonly title?: string })[];
}

/** `badge`: the task's own as the list has it, which is there first and newest; not given where it may be another workspace's. */
export function shownPrs(badge: PrBadge | undefined, data: SessionInfo | undefined): ShownPrs | undefined {
  const all = prsOf(data);
  const live = data && !data.prs ? all[0] : all.find((one) => badge && samePr(one.url, badge.url));
  const tone = data && !data.prs ? (live?.tone ?? badge?.tone) : badgeTone(badge);
  const shown = live ?? badge;
  if (!shown || !tone) return undefined;
  return {
    number: shown.number,
    url: shown.url,
    tone,
    ...(badge?.open ? { several: badge.open.count } : {}),
    ...(live ? { live } : {}),
    all: all.length || !badge ? all : [badge],
  };
}

/** What is not about one pull request: opening one for new commits, and finishing the task. */
const ofTask = (step: SessionStep): boolean => step.kind === "open_pr" || step.kind === "finish";

/**
 * The step the header puts forward, and the pull request it is about. With several open there is none about one of
 * them: which one it means would be a guess.
 */
export function headerStep(data: SessionInfo | undefined, done: boolean): { readonly step: SessionStep; readonly pr?: SessionPr } | undefined {
  const own = stepsLeft(data, done).find((step) => step.kind === data?.next);
  if (own && (!data?.prs || ofTask(own))) return { step: own, ...(data?.prs ? {} : { pr: prsOf(data)[0] }) };
  const open = (data?.prs ?? []).filter((pr) => pr.state === "OPEN");
  const [pr] = open;
  const step = open.length === 1 ? pr?.steps.find((one) => one.kind === pr.next) : undefined;
  return step && { step, pr };
}
