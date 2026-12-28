import * as stylex from "@stylexjs/stylex";
import type { ComponentPropsWithRef, ReactNode } from "react";
import { Icon, type IconComponent } from "@/icon";
import { IconCircleInfo, IconExclamationTriangle } from "@/icons/central";
import { colors, fontSize, lineHeight, radii, shadows } from "@/theme/tokens.stylex";
import { hasContent } from "./hasContent.ts";
import { withClass, type XStyle } from "./sx.ts";

export type NoticeProps = ComponentPropsWithRef<"div"> & {
  /** Something went wrong: said aloud at once, and its words can be selected. */
  problem?: boolean;
  /** Under it, smaller: the reason a server or a provider gave. */
  detail?: ReactNode;
  /** null: only words. */
  icon?: IconComponent | null;
  xstyle?: XStyle;
};

/** A box in the page with a line or two about what is around it. For what passes there is `toast`; for an empty list, `EmptyState`. */
export function Notice({ problem, detail, icon = problem ? IconExclamationTriangle : IconCircleInfo, className, xstyle, children, ...rest }: NoticeProps) {
  return (
    <div role={problem ? "alert" : undefined} {...rest} {...withClass(className, stylex.props(styles.root, problem ? styles.problem : styles.quiet, xstyle))}>
      {icon && <Icon icon={icon} className={stylex.props(styles.icon, problem && styles.problemIcon).className} />}
      <span {...stylex.props(styles.words)}>
        {children}
        {hasContent(detail) && <small {...stylex.props(styles.detail)}>{detail}</small>}
      </span>
    </div>
  );
}

const styles = stylex.create({
  root: { display: "flex", alignItems: "flex-start", gap: 8, minWidth: 0, paddingBlock: 10, paddingInline: 12, borderRadius: radii.md },
  quiet: { backgroundColor: colors.tray, boxShadow: shadows.hairlineInset, fontSize: fontSize.small, lineHeight: lineHeight.small, color: colors.muted },
  problem: { userSelect: "text", backgroundColor: colors.chip, fontSize: fontSize.body, lineHeight: lineHeight.body, color: colors.ink },
  icon: { flexShrink: 0, color: colors.faint },
  problemIcon: { marginTop: 2, color: colors.warn },
  words: { display: "flex", flexDirection: "column", gap: 4, minWidth: 0, overflowWrap: "anywhere" },
  detail: { fontSize: fontSize.small, lineHeight: lineHeight.small, color: colors.muted },
});
