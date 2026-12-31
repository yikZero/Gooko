// The one state a pull request shows: one color and one word wherever it shows, on every app. The server works it out as
// it sends a pull request.

import type { ConversationPrSummary, PrBadge, PrInfo, PrTone } from "../protocol.ts";

/** Merged or closed first (its checks no longer matter), then its checks, then whether it is a draft. */
export function prToneOf(pr: { readonly state: string; readonly draft?: boolean; readonly checks?: ConversationPrSummary["checks"] }): PrTone {
  const state = pr.state.toUpperCase();
  if (state === "MERGED") return "merged";
  if (state === "CLOSED") return "closed";
  if (pr.checks === "fail") return "failed";
  if (pr.checks === "pending") return "pending";
  return pr.draft || state === "DRAFT" ? "draft" : "open";
}

export const prBadgeOf = (pr: ConversationPrSummary): PrBadge => ({ ...pr, tone: prToneOf(pr) });

/** Several open ones as one: what needs someone first (a check failed), then what is still at work, then what is ready. */
const URGENT: readonly PrTone[] = ["failed", "pending", "open", "draft"];
export const urgentTone = (tones: readonly PrTone[]): PrTone => URGENT.find((tone) => tones.includes(tone)) ?? "open";

/** The state a session's pull requests show together: of several open ones that of all of them, else of the one shown. */
export const badgeTone = (badge: PrBadge | undefined): PrTone | undefined => badge?.open?.tone ?? badge?.tone;

export function prSummaryFromInfo(pr: PrInfo): ConversationPrSummary {
  const checks: ConversationPrSummary["checks"] = pr.checks ? (pr.checks.failed > 0 ? "fail" : pr.checks.pending > 0 ? "pending" : "pass") : undefined;
  return { number: pr.number, url: pr.url, state: pr.state, draft: pr.draft, ...(checks ? { checks } : {}) };
}
