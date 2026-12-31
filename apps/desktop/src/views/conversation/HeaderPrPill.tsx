// Compact session header PR pill with rich HoverCard (status badge, title, CI/review/conflict health, copyable branch); of
// several open ones how many, over a list of all of them.
import * as stylex from "@stylexjs/stylex";
import type { ComponentProps } from "react";
import { Badge } from "@/components/ui/Badge";
import { HoverCard } from "@/components/ui/HoverCard";
import { Tooltip } from "@/components/ui/Tooltip";
import { useCopyFeedback } from "@/components/ui/useCopyFeedback";
import { IconBranch, IconCheckmark1 } from "@/icons/central";
import { colors, fontSize, lineHeight, motion, radii, typography } from "@/theme/tokens.stylex";
import { openPr, PrMark } from "../../components/PrMark.tsx";
import { PR_BADGE_TONE, prRepoLabel, prStateKey } from "../../format.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import type { ShownPrs } from "../session/shownPrs.ts";

const styles = stylex.create({
  prPill: {
    flexShrink: 0,
    display: "inline-flex",
    alignItems: "center",
    height: 22,
    paddingBlock: 0,
    paddingInline: 6,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: {
      default: "transparent",
      ":hover": colors.line,
    },
    backgroundColor: {
      default: colors.chip,
      ":hover": colors.chipHover,
    },
    font: "inherit",
    WebkitAppRegion: "no-drag",
    transitionProperty: "background-color, border-color",
    transitionDuration: motion.fast,
    transitionTimingFunction: "ease",
  },
  card: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
    minWidth: 0,
  },
  head: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.muted,
  },
  repo: {
    fontFamily: typography.mono,
    color: colors.muted,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  diff: {
    display: "inline-flex",
    gap: 4,
    marginLeft: "auto",
    flexShrink: 0,
    fontFamily: typography.mono,
    fontVariantNumeric: "tabular-nums",
  },
  diffAdd: { color: colors.ok },
  diffDel: { color: colors.danger },
  // Up to two lines: the card is where the full title is read.
  title: {
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    fontWeight: 500,
    color: colors.ink,
    overflow: "hidden",
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
    overflowWrap: "anywhere",
  },
  list: { display: "flex", flexDirection: "column", gap: 2, minWidth: 0, marginBlock: -6 },
  listRow: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    minWidth: 0,
    paddingBlock: 6,
    paddingInline: 8,
    marginInline: -8,
    borderRadius: radii.sm,
    textDecorationLine: "none",
    backgroundColor: { default: "transparent", ":hover": colors.hover },
  },
  listTitle: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: colors.ink },
  listOver: { color: colors.muted },
  health: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
  },
  foot: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    minWidth: 0,
    paddingTop: 6,
    borderTopWidth: 0.5,
    borderTopStyle: "solid",
    borderTopColor: colors.line,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.muted,
  },
  branchBtn: {
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    minWidth: 0,
    maxWidth: "100%",
    paddingBlock: 2,
    paddingInline: 4,
    marginLeft: -4,
    borderRadius: radii.sm,
    borderWidth: 0,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.hover,
    },
    color: {
      default: colors.muted,
      ":hover": colors.ink,
    },
    fontFamily: typography.mono,
    fontSize: fontSize.caption,
    lineHeight: lineHeight.caption,
    transitionProperty: "background-color, color",
    transitionDuration: motion.fast,
  },
  branchText: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  author: {
    flexShrink: 0,
    maxWidth: 96,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
});

interface PillProps {
  pr: ShownPrs;
  branch?: string;
  base?: string;
  /** Where all of them are. */
  onOpenDetails: () => void;
}

export function HeaderPrPill(props: PillProps) {
  return props.pr.several ? <SeveralPrsPill {...props} several={props.pr.several} /> : <OnePrPill {...props} />;
}

/** The pill itself, as the trigger of its card. */
function Pill(props: ComponentProps<"button">) {
  return <button type="button" {...props} {...stylex.props(styles.prPill)} />;
}

function SeveralPrsPill({ pr, several, onOpenDetails }: PillProps & { several: number }) {
  const t = useT();
  return (
    <HoverCard
      side="bottom"
      align="start"
      openDelay={180}
      closeDelay={160}
      width={340}
      content={
        // Until its details are there, the one that is known.
        <span {...stylex.props(styles.list)}>
          {(pr.all.length > 0 ? pr.all : [{ ...pr, title: undefined }]).map((one) => (
            <a key={one.url} {...stylex.props(styles.listRow)} href={one.url} target="_blank" rel="noreferrer">
              <PrMark number={one.number} tone={one.tone} />
              <span {...stylex.props(styles.listTitle, (one.tone === "merged" || one.tone === "closed") && styles.listOver)}>{one.title}</span>
            </a>
          ))}
        </span>
      }
    >
      <Pill aria-label={[t("session.prCount", { count: several }), t(prStateKey(pr.tone))].join(t("common.factJoin"))} onClick={onOpenDetails}>
        <PrMark number={pr.number} tone={pr.tone} several={several} />
      </Pill>
    </HoverCard>
  );
}

function OnePrPill({ pr, branch, base }: PillProps) {
  const { tone, live: livePr } = pr;
  const t = useT();
  const branchCopy = useCopyFeedback();
  const healthItems: { key: string; text: string; tone?: "ok" | "warn" }[] = [];
  if (livePr?.checks && livePr.checks.total > 0) {
    if (livePr.checks.failed > 0) {
      healthItems.push({ key: "ci", text: t("session.checksFailed", { count: livePr.checks.failed }), tone: "warn" });
    } else if (livePr.checks.pending > 0) {
      healthItems.push({ key: "ci", text: t("session.checksPending", { count: livePr.checks.pending }) });
    } else {
      healthItems.push({ key: "ci", text: t("session.checksPassed", { count: livePr.checks.passed }), tone: "ok" });
    }
  }
  if (livePr?.reviewDecision === "APPROVED") {
    healthItems.push({ key: "review", text: t("session.reviewApproved"), tone: "ok" });
  } else if (livePr?.reviewDecision === "CHANGES_REQUESTED") {
    healthItems.push({ key: "review", text: t("session.reviewChangesRequested"), tone: "warn" });
  }
  if (livePr?.mergeable === "CONFLICTING") {
    healthItems.push({ key: "conflict", text: t("session.mergeConflict"), tone: "warn" });
  }
  if (livePr?.commentCount && livePr.commentCount > 0) {
    healthItems.push({
      key: "comments",
      text: t("session.prComments", { count: livePr.commentCount }),
    });
  }

  return (
    <HoverCard
      side="bottom"
      align="start"
      openDelay={180}
      closeDelay={160}
      width={340}
      content={
        <span {...stylex.props(styles.card)}>
          <span {...stylex.props(styles.head)}>
            <Badge size="sm" tone={PR_BADGE_TONE[tone]} dot={tone === "pending"} live={tone === "pending"}>
              {t(prStateKey(tone))}
            </Badge>
            <span {...stylex.props(styles.repo)}>{prRepoLabel(pr)}</span>
            {livePr?.additions !== undefined && livePr.deletions !== undefined && (
              <span {...stylex.props(styles.diff)}>
                <span {...stylex.props(styles.diffAdd)}>+{livePr.additions}</span>
                <span {...stylex.props(styles.diffDel)}>−{livePr.deletions}</span>
              </span>
            )}
          </span>
          {livePr?.title && <span {...stylex.props(styles.title)}>{livePr.title}</span>}
          {healthItems.length > 0 && (
            <span {...stylex.props(styles.health)}>
              {healthItems.map((item) => (
                <Badge key={item.key} tone={item.tone === "ok" ? "success" : item.tone === "warn" ? "warning" : "neutral"}>
                  {item.text}
                </Badge>
              ))}
            </span>
          )}
          {(branch || livePr?.author) && (
            <span {...stylex.props(styles.foot)}>
              {branch ? (
                <Tooltip content={t("session.copyBranch")} side="top">
                  <button type="button" {...stylex.props(styles.branchBtn)} onClick={() => void branchCopy.copy(branch)}>
                    <Icon icon={branchCopy.copied ? IconCheckmark1 : IconBranch} size={branchCopy.copied ? 12 : 14} />
                    <span {...stylex.props(styles.branchText)}>{base ? `${branch} → ${base}` : branch}</span>
                  </button>
                </Tooltip>
              ) : (
                <span />
              )}
              {livePr?.author && <span {...stylex.props(styles.author)}>{livePr.author}</span>}
            </span>
          )}
        </span>
      }
    >
      <Pill aria-label={t("session.openPr", { number: pr.number, state: t(prStateKey(tone)) })} onClick={() => openPr(pr.url)}>
        <PrMark number={pr.number} tone={tone} />
      </Pill>
    </HoverCard>
  );
}
