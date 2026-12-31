// PR icon + number in the PR's status color in the conversation header, of several open ones how many; the icon alone, in
// gray, in the sidebar rows.

import * as stylex from "@stylexjs/stylex";
import { IconMerged, IconPullRequest } from "@/icons/central";
import { colors, fontSize, lineHeight, typography } from "@/theme/tokens.stylex";
import type { PrBadge, PrTone } from "../../../../src/protocol.ts";
import { badgeTone } from "../../../../src/shared/pr-tone.ts";
import { prStateKey } from "../format.ts";
import type { Translate } from "../i18n.ts";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";

const styles = stylex.create({
  mark: {
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    flexShrink: 0,
    fontFamily: typography.mono,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    fontWeight: 500,
    color: colors.muted,
  },
  open: { color: colors.ok },
  merged: { color: colors.merged },
  failed: { color: colors.warn },
  closed: { textDecoration: "line-through" },
  numbered: { "--gooko-icon-stroke": 1.75 },
  // Words, not a number: as the rest of the interface.
  count: { fontFamily: typography.sans, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" },
});

export function PrMark({
  number,
  tone,
  several,
  iconOnly = false,
}: {
  number: number;
  tone: PrTone;
  /** How many are open, when it is more than one: said in place of the number. */
  several?: number;
  /** The icon alone, without color: a list of rows is not the place to say how each pull request stands. */
  iconOnly?: boolean;
}) {
  const t = useT();
  return (
    <span
      {...stylex.props(
        styles.mark,
        !iconOnly && styles.numbered,
        !iconOnly && tone === "open" && styles.open,
        !iconOnly && tone === "merged" && styles.merged,
        !iconOnly && tone === "failed" && styles.failed,
      )}
      data-tone={tone}
    >
      <Icon icon={tone === "merged" ? IconMerged : IconPullRequest} />
      {!iconOnly &&
        (several ? (
          <span {...stylex.props(styles.count)}>{t("session.prCount", { count: several })}</span>
        ) : (
          <span {...stylex.props(tone === "closed" && styles.closed)}>#{number}</span>
        ))}
    </span>
  );
}

/** A task's pull requests as its rows have them (`ConversationInfo.pr`), as `PrMark` takes them. */
export const prMark = (badge: PrBadge) => ({ number: badge.number, tone: badgeTone(badge) ?? badge.tone, several: badge.open?.count });

/** The same in words, for a tooltip. */
export function prWords(t: Translate, badge: PrBadge): string {
  const { number, tone, several } = prMark(badge);
  return [several ? t("session.prCount", { count: several }) : `PR #${number}`, t(prStateKey(tone))].join(t("common.factJoin"));
}

/** Opens the PR on GitHub in the system browser (the main process hands http(s) window opens to the OS). */
export function openPr(url: string): void {
  window.open(url, "_blank", "noopener,noreferrer");
}
