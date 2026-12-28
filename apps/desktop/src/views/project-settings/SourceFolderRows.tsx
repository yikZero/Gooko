// The rows of a project's source folders, in its settings and in the dialog that makes one.

import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { CardRow, type CardRowProps, RowText } from "@/components/ui/Card";
import { IconFolder1, IconFolderAddRight } from "@/icons/central";
import { sharedStyles } from "@/theme/shared.styles";
import { colors, lineHeight } from "@/theme/tokens.stylex";
import { shortHome } from "../../format.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";

export interface SourceFolderRowProps extends Omit<CardRowProps, "name" | "children" | "xstyle"> {
  name: string;
  path: string;
  /** What can be done with it, at the end. */
  children: ReactNode;
  xstyle?: stylex.StyleXStyles;
}

export function SourceFolderRow({ name, path, children, xstyle, ...rest }: SourceFolderRowProps) {
  return (
    <CardRow {...rest} xstyle={[styles.row, xstyle]}>
      <Icon icon={IconFolder1} className={stylex.props(styles.icon).className} />
      <span {...stylex.props(styles.words)}>
        <RowText
          title={<span {...stylex.props(styles.cut)}>{name}</span>}
          titleTip={path}
          description={shortHome(path)}
          descriptionXstyle={[sharedStyles.mono, styles.cut, styles.path]}
        />
      </span>
      <span {...stylex.props(styles.actions)}>{children}</span>
    </CardRow>
  );
}

export function AddSourceFolderRow({ xstyle, ...rest }: Omit<CardRowProps, "children" | "xstyle"> & { onClick: () => void; xstyle?: stylex.StyleXStyles }) {
  const t = useT();
  return (
    <CardRow {...rest} xstyle={[styles.add, xstyle]}>
      <Icon icon={IconFolderAddRight} />
      <span>{t("project.addFolder")}</span>
    </CardRow>
  );
}

const styles = stylex.create({
  row: { "--gooko-icon-stroke": 1.75, gap: 10, paddingBlock: 8 },
  icon: { flexShrink: 0, color: colors.muted },
  words: { flex: 1, minWidth: 0 },
  cut: { minWidth: 0, overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" },
  path: { lineHeight: lineHeight.body },
  actions: { flexShrink: 0, display: "inline-flex", alignItems: "center", gap: 4 },
  add: { gap: 8, color: { default: colors.text, ":hover": colors.strong } },
});
