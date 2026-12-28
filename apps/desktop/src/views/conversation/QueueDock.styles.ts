import * as stylex from "@stylexjs/stylex";
import { rowHoverMarker } from "@/theme/markers.stylex";
import { colors, controlHeight, fontSize, lineHeight, motion, radii } from "@/theme/tokens.stylex";

export const queueDockStyles = stylex.create({
  // Rows on the composer's gray shelf (`composerStyles.shelf`), which gives the room around them.
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    minHeight: controlHeight.md,
    paddingLeft: 16,
    paddingRight: 10,
  },
  // In the place of the rows: as tall as one, so opening a message that waits alone moves nothing.
  headerEditing: {
    minHeight: controlHeight.lg,
  },
  headerTitle: {
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
  },
  list: {
    display: "flex",
    flexDirection: "column",
    paddingInline: 6,
    maxHeight: 216,
    overflowY: "auto",
    scrollbarWidth: "thin",
  },
  row: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: 8,
    flexShrink: 0,
    height: controlHeight.lg,
    // As much to the right of a button as over and under it.
    paddingLeft: 10,
    paddingRight: 4,
    borderRadius: radii.md,
  },
  rowOwn: {
    backgroundColor: {
      default: "transparent",
      ":hover": colors.chipHover,
      ":focus-within": colors.chipHover,
    },
    transitionProperty: "background-color, opacity",
    transitionDuration: motion.fast,
    transitionTimingFunction: "ease",
  },
  status: {
    marginLeft: "auto",
    flexShrink: 0,
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    paddingRight: 6,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.muted,
    whiteSpace: "nowrap",
  },
  listHidden: {
    display: "none",
  },
  rowDragging: {
    opacity: 0.4,
  },
  // Insertion line shown while dragging.
  dropBefore: {
    boxShadow: `0 -1.5px 0 0 ${colors.accent}`,
  },
  dropAfter: {
    boxShadow: `0 1.5px 0 0 ${colors.accent}`,
  },
  textBtn: {
    flexGrow: 0,
    flexShrink: 1,
    flexBasis: "auto",
    minWidth: 0,
    display: "block",
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    textAlign: "left",
    fontFamily: "inherit",
  },
  text: {
    display: "block",
    minWidth: 0,
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    color: colors.ink,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  textQuiet: {
    color: colors.muted,
  },
  attachmentChip: {
    flexShrink: 1,
    minWidth: 0,
    maxWidth: "45%",
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    height: 20,
    paddingInline: 6,
    borderRadius: radii.xs,
    backgroundColor: colors.chipHover,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.ink,
    fontVariantNumeric: "tabular-nums",
  },
  attachmentName: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  actions: {
    marginLeft: "auto",
    flexShrink: 0,
    display: "inline-flex",
    alignItems: "center",
    gap: 2,
    // Quiet until the row is pointed at or holds keyboard focus.
    opacity: {
      default: 0,
      [stylex.when.ancestor(":hover", rowHoverMarker)]: 1,
      [stylex.when.ancestor(":focus-within", rowHoverMarker)]: 1,
    },
    transitionProperty: "opacity",
    transitionDuration: motion.fast,
  },
  delete: {
    color: {
      default: colors.muted,
      ":hover:not(:disabled)": colors.danger,
    },
  },
  handle: {
    cursor: {
      default: "grab",
      ":active": "grabbing",
    },
  },
});
