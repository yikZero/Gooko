import * as stylex from "@stylexjs/stylex";
import { colors, controlHeight, fontSize, lineHeight, radii, shadows } from "@/theme/tokens.stylex";

export const routineStyles = stylex.create({
  proStack: {
    display: "flex",
    flexDirection: "column",
    gap: 20,
    marginTop: 12,
  },
  formField: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    minWidth: 0,
  },
  grow: {
    flex: 1,
    minWidth: 180,
  },
  fieldWide: {
    width: 260,
  },
  rows: {
    display: "flex",
    flexDirection: "column",
    borderRadius: radii.md,
    boxShadow: shadows.hairlineInset,
    backgroundColor: colors.tray,
  },
  row: { alignItems: "flex-start" },
  // Level with the first line of controls, also when they wrap.
  rowLabel: {
    flexShrink: 0,
    width: 72,
    lineHeight: controlHeight.md,
    fontSize: fontSize.body,
    color: colors.muted,
  },
  rowControl: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  days: { flexBasis: "100%" },
  labelRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  // The end of the line is the switch's.
  besideLabel: { marginInlineEnd: "auto" },
  fieldFrequency: {
    width: 148,
  },
  fieldTime: {
    width: 88,
  },
  fieldNarrow: {
    width: 148,
  },
  fieldLabel: {
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    fontWeight: 500,
    color: colors.strong,
  },
  fieldHint: {
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.muted,
  },
  foldHead: { paddingBlock: 12 },
  // Ended one-time routines, folded under the list.
  owners: { alignSelf: "flex-start", maxWidth: "100%" },
  endedToggle: { minHeight: 32, paddingInline: 2 },
  endedCount: {
    color: colors.muted,
  },
  detailActions: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    width: "100%",
  },
  detailEnd: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    marginLeft: "auto",
  },
  promptProse: {
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
  },
});
