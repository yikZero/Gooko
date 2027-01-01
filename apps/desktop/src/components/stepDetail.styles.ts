// StyleX definitions for StepDetail.tsx.
import * as stylex from "@stylexjs/stylex";
import { colors, focusRing, fontSize, lineHeight, radii, typography } from "@/theme/tokens.stylex";

export const stepDetailStyles = stylex.create({
  detail: {
    // Its frame is flush with the name of the step.
    marginBlock: 4,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.line,
    borderRadius: radii.md,
    overflow: "hidden",
  },
  detailTitle: {
    paddingTop: 8,
    paddingInline: 10,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.muted,
  },
  // A title with an action at its end (copy): the button sets the height, so the text keeps the plain title's place.
  detailTitleBar: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    minHeight: 26,
    paddingTop: 6,
    paddingRight: 4,
  },
  detailTitleText: {
    flex: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  detailRule: {
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.line,
  },
  detailCode: {
    margin: 0,
    paddingTop: 4,
    paddingBottom: 8,
    paddingInline: 10,
    fontFamily: typography.mono,
    fontSize: fontSize.code,
    lineHeight: lineHeight.code,
    color: colors.text,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  detailCodeCut: {
    paddingBottom: 2,
  },
  detailMore: {
    outlineOffset: focusRing.inside,
    marginBottom: 8,
    paddingBlock: 0,
    paddingInline: 10,
    borderWidth: 0,
    backgroundColor: "transparent",
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: {
      default: colors.faint,
      ":hover": colors.muted,
    },
  },
  // Before the last lines of an output: the lines it stands for are above them.
  detailMoreBefore: {
    marginTop: 2,
    marginBottom: 0,
  },
  detailLast: {
    paddingBottom: 8,
  },
  detailOutput: {
    color: colors.muted,
  },
  thought: {
    paddingBlock: 2,
    paddingInline: 6,
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    color: colors.muted,
    overflowWrap: "anywhere",
  },
  detailThought: {
    paddingTop: 2,
    paddingBottom: 6,
    paddingInline: 4,
  },
  // Its first lines, the last of them fading.
  detailThoughtCut: {
    maxHeight: 100,
    paddingBottom: 0,
    marginBottom: 2,
    overflow: "hidden",
    maskImage: "linear-gradient(to bottom, black calc(100% - 24px), transparent 100%)",
  },
});
