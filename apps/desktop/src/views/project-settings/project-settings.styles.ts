import * as stylex from "@stylexjs/stylex";
import { colors, fontSize, lineHeight } from "@/theme/tokens.stylex";

export const projectSettingsStyles = stylex.create({
  scriptCard: {
    paddingBlock: 16,
    paddingInline: 16,
    display: "flex",
    flexDirection: "column",
    gap: 10,
  },
  scriptFoot: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  footStatus: {
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.muted,
    minWidth: 0,
    overflowWrap: "anywhere",
  },
});
