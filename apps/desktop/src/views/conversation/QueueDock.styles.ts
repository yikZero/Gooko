import * as stylex from "@stylexjs/stylex";
import { rowHoverMarker } from "@/theme/markers.stylex";
import { colors, controlHeight, fontSize, lineHeight, motion, radii } from "@/theme/tokens.stylex";

export const queueDockStyles = stylex.create({
  // Over the rows, a little lower than one. While editing the title takes the rows' place, and keeps a row's height
  // (`composerStyles.shelfRow`), so opening a message that waits alone moves nothing.
  headerOverRows: {
    minHeight: controlHeight.md,
  },
  headerTitle: {
    flexGrow: 1,
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
  },
  list: {
    display: "flex",
    flexDirection: "column",
    // Out to the shelf's edges, so that its scroll bar stands beside the rows.
    marginInline: -6,
    paddingInline: 6,
    maxHeight: 216,
    overflowY: "auto",
    scrollbarWidth: "thin",
  },
  row: {
    position: "relative",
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
  // As a file in a reply: its mark and its name, no box. Quieter than the words it stands after.
  brings: {
    flexShrink: 1,
    minWidth: 0,
    maxWidth: "45%",
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    marginLeft: 4,
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
  },
  bringsName: {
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
