import * as stylex from "@stylexjs/stylex";
import { messageHoverMarker } from "@/theme/markers.stylex";
import { bubbleColors, colors, controlHeight, fontSize, layout, lineHeight, motion, radii, shadows, typography } from "@/theme/tokens.stylex";

const REDUCED_MOTION = "@media (prefers-reduced-motion: reduce)" as const;

const fadeIn = stylex.keyframes({
  from: {
    opacity: 0,
    transform: "translateY(-4px)",
  },
  to: {
    opacity: 1,
    transform: "translateY(0)",
  },
});

const fadeBack = stylex.keyframes({ to: { opacity: 0.6 } });
const jumpFade = stylex.keyframes({ "0%, 35%": { opacity: 1 }, "100%": { opacity: 0 } });

/** Room above the first message in the scroll container. */
export const MESSAGES_PADDING_TOP = 20;

export const conversationStyles = stylex.create({
  // ConversationPage & ConversationChatColumn layout
  pageBody: {
    position: "relative",
    flex: 1,
    minHeight: 0,
    display: "flex",
  },
  // Its own ground: over a very long chat it glides across the text.
  sidePane: { backgroundColor: colors.panel },
  sessionSplit: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    width: "100%",
    height: "100%",
  },
  pageCol: {
    flex: 1,
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    minHeight: 0,
  },
  setupStage: {
    flex: 1,
    minHeight: 0,
    overflowY: "auto",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    paddingTop: 32,
    paddingRight: 24,
    paddingBottom: 32,
    paddingLeft: 24,
  },
  decisionDock: {
    userSelect: "text",
    // Above the composer's top fade (Composer.styles.ts wrapFade), which otherwise washes out a docked card's lower edge.
    position: "relative",
    zIndex: 1,
    flexShrink: 0,
    paddingBlock: 4,
    paddingInline: layout.columnInset,
  },

  // Conversation stage & messages list
  chatStage: {
    position: "relative",
    flex: 1,
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
  },
  messages: {
    userSelect: "text",
    flex: 1,
    minHeight: 0,
    // Its size is its column's, never its rows': without this, each letter typed in the composer lays out every row.
    contain: "size",
    // Lets what is inside measure itself by the view (`cqh`).
    containerType: "size",
    overflowY: "auto",
    // The browser's scroll anchoring keeps the reader's place as rows above change height (anchorKeeper.ts covers
    // the two commits it can't).
    overscrollBehaviorY: "contain",
    paddingRight: layout.columnInset,
    paddingBottom: 0,
    paddingLeft: layout.columnInset,
    // A block container: as a flex column, every streamed frame re-measured the whole list as a flex item
    // (layout time grew with the loaded history).
    display: "block",
  },
  messageList: {
    display: "block",
    width: "100%",
    flexShrink: 0,
  },
  messageRow: {
    display: "flex",
    flexDirection: "column",
  },
  // The messages are drawn off their place while they glide (chatScroll.ts): that adds nothing to what can be scrolled.
  messagesClip: {
    overflowX: "visible",
    overflowY: "clip",
  },
  messagesContent: {
    display: "flex",
    flexDirection: "column",
    // No gap: the room between items is decided per pair (rhythm.ts), as <Gap> elements.
    minHeight: "100cqh",
    // Here, not on the list: what glides is clipped at the list's own edge.
    paddingTop: MESSAGES_PADDING_TOP,
    // Lives on the inner flex child (not the overflow flex container) so Chromium always preserves scrollable
    // clearance above the composer's 18px top fade gradient when scrolled to the bottom.
    paddingBottom: 48,
  },
  chatLoading: {
    display: "flex",
    flexDirection: "column",
    gap: 16,
    paddingTop: MESSAGES_PADDING_TOP + 8,
  },
  chatLoadingUser: {
    alignSelf: "flex-end",
  },
  chatLoadingAssistant: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
  },
  chatEmptyState: {
    userSelect: "none",
    margin: "auto",
  },

  // User message & structured answer card
  msgUserWrap: {
    position: "relative",
    scrollMarginTop: 56,
    alignSelf: "flex-end",
    maxWidth: "82%",
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-end",
    gap: 6,
  },
  // Who a message is from and the person's words that led to it, folded: what opens takes its own room with it.
  msgSender: { display: "flex", flexDirection: "column", alignItems: "flex-end", maxWidth: "100%" },
  // With the 4 px beside the words of each, 12 between the two.
  msgSenderLine: { display: "flex", alignItems: "center", gap: 4, color: colors.muted, fontSize: fontSize.small, lineHeight: lineHeight.small },
  // As much room and as tall as the name beside it.
  msgSaidToggle: { paddingBlock: 2, paddingInline: 4 },
  msgSaid: { display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 6, paddingBlockStart: 6 },
  msgPending: {
    opacity: 0.6,
  },
  // Most are read before this begins, and then nothing about them changes.
  msgUnread: {
    animationName: fadeBack,
    animationDuration: "240ms",
    animationDelay: "1.5s",
    animationFillMode: "forwards",
  },
  msgPendingNote: {
    alignSelf: "flex-end",
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.muted,
  },
  msgUserRow: {
    position: "relative",
    display: "flex",
    alignItems: "flex-end",
    justifyContent: "flex-end",
    maxWidth: "100%",
  },
  msgUser: {
    // The focus ring of what stands on it, in its own ink: the page's is as dark as the bubble.
    "--gooko-focus": bubbleColors.muted,
    "--gooko-typed-code": "color-mix(in srgb, currentColor 14%, transparent)",
    position: "relative",
    alignSelf: "auto",
    maxWidth: "100%",
    backgroundColor: bubbleColors.bg,
    boxShadow: `inset 0 0 0 0.5px ${bubbleColors.border}`,
    borderRadius: radii.xl,
    paddingBlock: 8,
    paddingInline: 16,
    whiteSpace: "pre-wrap",
    overflowWrap: "break-word",
    color: bubbleColors.ink,
    fontSize: fontSize.message,
    lineHeight: lineHeight.message,
    "::selection": {
      backgroundColor: bubbleColors.selection,
    },
  },
  msgUserFromAssistant: {
    "--gooko-focus": colors.muted,
    "--gooko-typed-code": "var(--gooko-chip-hover)",
    backgroundColor: colors.tray,
    boxShadow: shadows.hairlineInset,
    color: colors.ink,
  },
  msgUserText: {
    position: "relative",
    whiteSpace: "pre-wrap",
    overflowWrap: "break-word",
  },
  msgUserTextCollapsed: {
    // Ten lines: USER_MESSAGE_COLLAPSED_HEIGHT (turnFolding.ts).
    maxHeight: 240,
    // Not "hidden": focusing or finding inside must not scroll the folded text under its fade.
    overflow: "clip",
  },
  msgUserFade: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    // Solid at the foot, where "Show all" stands, so it never lies on a half-faded line.
    height: 64,
    backgroundImage: `linear-gradient(to bottom, transparent 0%, ${bubbleColors.bg} 70%)`,
    pointerEvents: "none",
  },
  msgUserFadeFromAssistant: {
    backgroundImage: `linear-gradient(to bottom, transparent 0%, ${colors.tray} 70%)`,
  },
  msgUserToggle: {
    // In the bubble's ink, whichever it is.
    color: { default: "color-mix(in srgb, currentColor 70%, transparent)", ":hover:not(:disabled)": "inherit" },
  },
  // Folded: the whole faded strip, the words at its foot. In from the bubble's edges by its padding.
  msgUserToggleOver: {
    position: "absolute",
    left: 16,
    width: "calc(100% - 32px)",
    bottom: 8,
    height: 64,
    alignItems: "flex-end",
  },
  msgUserToggleUnder: { display: "flex", marginTop: 6 },
  msgAnswerCard: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    minWidth: "min(180px, 100%)",
    borderRadius: radii.lg,
    paddingBlock: 8,
    paddingInline: 12,
  },
  msgAnswerCardHoverable: {
    backgroundColor: {
      default: bubbleColors.bg,
      ":hover": bubbleColors.hover,
    },
    transitionProperty: "background-color",
    transitionDuration: motion.fast,
    transitionTimingFunction: layout.ease,
  },
  msgAnswerList: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    margin: 0,
  },
  msgAnswerItem: {
    display: "flex",
    flexDirection: "column",
    gap: 2,
  },
  msgAnswerDt: {
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: bubbleColors.muted,
    "::selection": {
      backgroundColor: bubbleColors.selection,
    },
  },
  msgAnswerDd: {
    margin: 0,
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    fontWeight: 500,
    color: bubbleColors.ink,
    "::selection": {
      backgroundColor: bubbleColors.selection,
    },
  },
  msgAnswerDdSkipped: {
    fontWeight: 400,
    color: bubbleColors.muted,
  },

  // Assistant turn container
  msgAssistant: {
    position: "relative",
    scrollMarginTop: 56,
    display: "flex",
    flexDirection: "column",
    gap: 6,
    color: colors.ink,
    fontSize: fontSize.message,
    lineHeight: lineHeight.message,
  },
  // With the gap, as far from the words as one paragraph from the next: any closer, the buttons hang on the last line.
  // Below, as far to the icons of copy and quote: those are for the whole reply, not for the buttons.
  msgReplies: { marginTop: 4, marginBottom: 4 },

  // Hover footer rows (copy + timestamp beneath user and assistant messages)
  msgUserFooter: {
    position: "absolute",
    top: "100%",
    right: -4,
    zIndex: 2,
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    paddingTop: 2,
    whiteSpace: "nowrap",
    opacity: {
      default: 0,
      [stylex.when.ancestor(":hover", messageHoverMarker)]: 1,
      [stylex.when.ancestor(":focus-within", messageHoverMarker)]: 1,
    },
    pointerEvents: {
      default: "none",
      [stylex.when.ancestor(":hover", messageHoverMarker)]: "auto",
      [stylex.when.ancestor(":focus-within", messageHoverMarker)]: "auto",
    },
    transitionProperty: { default: "opacity", [REDUCED_MOTION]: "none" },
    transitionDuration: motion.fast,
    transitionTimingFunction: "ease",
  },
  msgAssistantFooterEarlier: {
    position: "absolute",
    top: "100%",
    left: -4,
    zIndex: 2,
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    paddingTop: 2,
    whiteSpace: "nowrap",
    opacity: {
      default: 0,
      [stylex.when.ancestor(":hover", messageHoverMarker)]: 1,
      [stylex.when.ancestor(":focus-within", messageHoverMarker)]: 1,
    },
    pointerEvents: {
      default: "none",
      [stylex.when.ancestor(":hover", messageHoverMarker)]: "auto",
      [stylex.when.ancestor(":focus-within", messageHoverMarker)]: "auto",
    },
    transitionProperty: { default: "opacity", [REDUCED_MOTION]: "none" },
    transitionDuration: motion.fast,
    transitionTimingFunction: "ease",
  },
  msgAssistantFooterLatest: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    marginLeft: -4,
    width: "fit-content",
    whiteSpace: "nowrap",
  },
  msgTime: {
    fontSize: fontSize.small,
    // As high as the buttons beside it.
    lineHeight: controlHeight.sm,
    // The footer hangs over the edge by the room in its buttons, so that their icons are in line with the text: the time
    // has none, and is in line by itself where it is the first or the last there.
    marginLeft: { default: 0, ":first-child": 4 },
    marginRight: { default: 0, ":last-child": 4 },
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
    userSelect: "none",
    cursor: "default",
    whiteSpace: "nowrap",
  },
  msgTimeTooltip: {
    maxWidth: "none",
    whiteSpace: "nowrap",
  },
  msgTimeHover: {
    opacity: {
      default: 0,
      [stylex.when.ancestor(":hover", messageHoverMarker)]: 1,
      [stylex.when.ancestor(":focus-within", messageHoverMarker)]: 1,
    },
    pointerEvents: {
      default: "none",
      [stylex.when.ancestor(":hover", messageHoverMarker)]: "auto",
      [stylex.when.ancestor(":focus-within", messageHoverMarker)]: "auto",
    },
    transitionProperty: { default: "opacity", [REDUCED_MOTION]: "none" },
    transitionDuration: motion.fast,
    transitionTimingFunction: "ease",
  },

  // Messages that never reached the agent: restrained warm notice card with clamped previews and quick actions.
  interrupted: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    paddingBlock: 10,
    paddingInline: 12,
    borderRadius: radii.lg,
    backgroundColor: colors.warnSoft,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: `color-mix(in srgb, ${colors.warn} 20%, transparent)`,
  },
  interruptedHead: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  interruptedTitle: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    fontWeight: 500,
    "--gooko-icon-stroke": 1.75,
    color: colors.warn,
  },
  interruptedActions: {
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    flexShrink: 0,
  },
  interruptedList: {
    display: "flex",
    flexDirection: "column",
    gap: 4,
  },
  interruptedItem: {
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    color: colors.text,
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
    overflow: "hidden",
    overflowWrap: "anywhere",
  },

  // Floating top history loader & bottom jump pill
  earlierOverlay: {
    position: "absolute",
    top: 10,
    left: "50%",
    translate: "-50% 0",
    zIndex: 3,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: 28,
    height: 28,
    borderRadius: radii.pill,
    backgroundColor: colors.card,
    boxShadow: shadows.card,
    color: colors.muted,
    pointerEvents: "none",
    animationName: {
      default: fadeIn,
      [REDUCED_MOTION]: "none",
    },
    animationDuration: motion.fast,
    animationTimingFunction: "ease",
    animationFillMode: "both",
  },
  jumpBottom: {
    position: "absolute",
    left: "50%",
    bottom: 12,
    translate: "-50% 0",
    zIndex: 4,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: 32,
    height: 32,
    padding: 0,
    borderWidth: 0,
    borderRadius: radii.pill,
    backgroundColor: {
      default: colors.card,
      ":hover": colors.tray,
    },
    color: colors.ink,
    boxShadow: shadows.pop,
    transform: {
      default: null,
      ":hover": "translateY(1px)",
    },
    // Stays mounted: shown/hidden is a transition, so it can leave as well as arrive.
    transitionProperty: {
      default: "opacity, translate, scale, background-color, transform, color",
      [REDUCED_MOTION]: "none",
    },
    transitionDuration: `${motion.base}, ${motion.base}, ${motion.base}, ${motion.fast}, ${motion.base}, ${motion.fast}`,
    transitionTimingFunction: `ease, ${layout.ease}, ${layout.ease}, ease, ${layout.ease}, ease`,
  },
  // Leaving: a little quicker than arriving, sinking toward the composer.
  jumpBottomHidden: {
    opacity: 0,
    translate: "-50% 6px",
    scale: 0.9,
    pointerEvents: "none",
    transitionDuration: `${motion.fast}, ${motion.fast}, ${motion.fast}, ${motion.fast}, ${motion.base}, ${motion.fast}`,
  },
  jumpBottomDot: {
    position: "absolute",
    top: 4,
    right: 4,
    boxShadow: `0 0 0 2px ${colors.card}`,
  },

  // Receipt pills strip, as far from the words as `msgReplies`.
  receiptStrip: {
    marginTop: 4,
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
  },
  receiptPill: {
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    maxWidth: "100%",
    height: controlHeight.sm,
    paddingBlock: 0,
    paddingInline: 8,
    borderWidth: 0,
    borderRadius: radii.pill,
    backgroundColor: colors.tray,
    boxShadow: shadows.hairlineInset,
    color: colors.muted,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
  },
  receiptPillText: {
    minWidth: 0,
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
  },
  receiptPillIcon: {
    flexShrink: 0,
    color: colors.faint,
  },
  receiptPillLink: {
    backgroundColor: {
      default: colors.tray,
      ":hover": colors.hover,
    },
    color: {
      default: colors.muted,
      ":hover": colors.ink,
    },
    transitionProperty: "background-color, color",
    transitionDuration: motion.fast,
    transitionTimingFunction: "ease",
  },
  receiptPillPreview: {
    backgroundColor: {
      default: colors.tray,
      ":hover": colors.hover,
      ":focus-visible": colors.hover,
    },
    color: {
      default: colors.muted,
      ":hover": colors.ink,
      ":focus-visible": colors.ink,
    },
    transitionProperty: "background-color, color",
    transitionDuration: motion.fast,
    transitionTimingFunction: "ease",
  },
  receiptPillAskPending: {
    color: colors.ink,
  },
  // What a turn kept: words only, lighter than the answer over them.
  receiptLine: {
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    maxWidth: "100%",
    height: controlHeight.sm,
    marginInlineEnd: 6,
    padding: 0,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: "transparent",
    color: colors.muted,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
  },
  receiptLineLive: {
    color: { default: colors.muted, ":hover": colors.ink, ":focus-visible": colors.ink },
    transitionProperty: "color",
    transitionDuration: motion.fast,
    transitionTimingFunction: "ease",
  },
  receiptLineIcon: {
    flexShrink: 0,
    color: colors.faint,
  },
  receiptLineArrow: {
    flexShrink: 0,
    marginInlineStart: -2,
    color: colors.faint,
  },

  // Inline decision receipt card (merged into the assistant turn that asked)
  decisionSkippedPill: {
    alignSelf: "flex-start",
    paddingInline: 10,
  },
  decisionReceipt: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
    alignSelf: "flex-start",
    width: "fit-content",
    maxWidth: "min(440px, 100%)",
    paddingBlock: 6,
    // The question mark's ink sits 4px inside its box: less padding before it evens the two sides out.
    paddingInlineStart: 8,
    paddingInlineEnd: 12,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.line,
    borderRadius: radii.md,
    backgroundColor: colors.tray,
  },
  decisionReceiptMulti: {
    minWidth: "min(220px, 100%)",
  },
  decisionReceiptHoverable: {
    borderColor: {
      default: colors.line,
      ":hover": colors.lineStrong,
    },
    backgroundColor: {
      default: colors.tray,
      ":hover": colors.hover,
    },
    transitionProperty: "background-color, border-color",
    transitionDuration: motion.fast,
    transitionTimingFunction: layout.ease,
  },
  // Icon in its own column, centered on the first line; the text beside it wraps under itself, not under the icon.
  decisionReceiptLine: {
    display: "grid",
    gridTemplateColumns: "16px minmax(0, 1fr)",
    columnGap: 4,
    alignItems: "start",
  },
  decisionReceiptIconBox: {
    display: "flex",
    alignItems: "center",
    height: lineHeight.body,
  },
  decisionReceiptIcon: {
    flexShrink: 0,
    color: colors.faint,
  },
  decisionReceiptHead: {
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    color: colors.muted,
  },
  // Question and answer on one baseline when they fit; the answer goes under the question when they don't.
  decisionReceiptPair: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    columnGap: 12,
    rowGap: 2,
    minWidth: 0,
  },
  decisionReceiptTopic: {
    minWidth: 0,
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    color: colors.muted,
    overflowWrap: "anywhere",
  },
  decisionReceiptValue: {
    minWidth: 0,
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    fontWeight: 500,
    color: colors.ink,
    overflowWrap: "anywhere",
  },
  // Each answer under its question, lined up with the head's text.
  decisionReceiptList: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
    margin: 0,
    paddingInlineStart: 20,
  },
  decisionReceiptRow: {
    display: "flex",
    flexDirection: "column",
    gap: 2,
    minWidth: 0,
  },
  decisionReceiptDt: {
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.muted,
    overflowWrap: "anywhere",
  },
  decisionReceiptDd: {
    margin: 0,
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    fontWeight: 500,
    color: colors.ink,
    overflowWrap: "anywhere",
  },
  decisionReceiptDdSkipped: {
    fontWeight: 400,
    color: colors.muted,
  },

  // Historical asked-question hover card
  askPreviewCard: {
    maxHeight: "min(520px, var(--available-height, calc(100vh - 32px)))",
    paddingBlock: 12,
    paddingInline: 12,
    borderRadius: radii.lg,
  },
  askPreview: {
    display: "flex",
    flexDirection: "column",
    gap: 12,
  },
  askPreviewItem: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
  },
  askPreviewItemDivided: {
    paddingTop: 12,
    borderTopWidth: 0.5,
    borderTopStyle: "solid",
    borderTopColor: colors.line,
  },
  askPreviewEyebrow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    fontWeight: 500,
    color: colors.muted,
  },
  askPreviewCount: {
    flexShrink: 0,
    color: colors.muted,
  },
  askPreviewQ: {
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    fontWeight: 500,
    color: colors.ink,
  },
  askPreviewContext: {
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    fontWeight: 400,
    color: colors.muted,
  },
  askPreviewFacts: {
    display: "grid",
    gridTemplateColumns: "minmax(44px, max-content) minmax(0, 1fr)",
    columnGap: 10,
    rowGap: 4,
    marginTop: 2,
    marginRight: 0,
    marginBottom: 0,
    marginLeft: 0,
    paddingBlock: 6,
    paddingInline: 8,
    borderRadius: radii.sm,
    backgroundColor: colors.tray,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
  },
  askPreviewFact: {
    display: "contents",
  },
  askPreviewFactDt: {
    maxWidth: 100,
    overflowWrap: "anywhere",
    color: colors.muted,
  },
  askPreviewFactDd: {
    margin: 0,
    minWidth: 0,
    color: colors.text,
    overflowWrap: "anywhere",
  },
  askPreviewOptions: {
    display: "flex",
    flexDirection: "column",
    gap: 4,
    marginTop: 2,
    marginRight: 0,
    marginBottom: 0,
    marginLeft: 0,
    padding: 0,
    listStyle: "none",
  },
  askPreviewOpt: {
    display: "flex",
    alignItems: "flex-start",
    gap: 6,
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    color: colors.text,
  },
  askPreviewOptDim: {
    color: colors.muted,
  },
  askPreviewOptSelected: {
    fontWeight: 500,
    color: colors.ink,
  },
  askPreviewMarker: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    width: 14,
    height: lineHeight.body,
    color: colors.faint,
  },
  askPreviewMarkerSelected: {
    color: colors.ink,
  },
  askPreviewOptTitle: {
    flex: 1,
    minWidth: 0,
  },
  askPreviewRec: {
    flexShrink: 0,
    fontSize: fontSize.small,
    fontWeight: 400,
    color: colors.muted,
  },
  askPreviewAnswer: {
    display: "flex",
    alignItems: "flex-start",
    gap: 4,
    marginTop: 2,
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    fontWeight: 500,
    color: colors.ink,
  },
  askPreviewAnswerIcon: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    width: 16,
    height: lineHeight.body,
    color: colors.ink,
  },
  askPreviewSkipped: {
    display: "flex",
    alignItems: "flex-start",
    gap: 4,
    marginTop: 2,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    fontWeight: 400,
    color: colors.muted,
  },
  askPreviewSkippedMarker: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    width: 16,
    height: lineHeight.small,
    color: colors.faint,
  },

  // Memory & profile receipt hover preview card
  receiptPreviewCard: {
    display: "flex",
    flexDirection: "column",
    padding: 0,
    borderRadius: radii.lg,
    overflow: "hidden",
  },
  receiptPreview: {
    display: "flex",
    flexDirection: "column",
    flex: 1,
    minHeight: 0,
  },
  receiptPreviewHead: {
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingBlock: 8,
    paddingInline: 12,
    backgroundColor: colors.tray,
    borderBottomWidth: 0.5,
    borderBottomStyle: "solid",
    borderBottomColor: colors.line,
  },
  receiptPreviewPath: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    fontWeight: 500,
    "--gooko-icon-stroke": 1.75,
    color: colors.text,
  },
  receiptPreviewPathIcon: {
    flexShrink: 0,
    color: colors.muted,
  },
  receiptPreviewPathText: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  receiptPreviewMeta: {
    flexShrink: 0,
    fontSize: fontSize.caption,
    lineHeight: lineHeight.caption,
    color: colors.muted,
  },
  receiptPreviewBody: {
    flex: 1,
    minHeight: 0,
    maxHeight: 280,
    overflowY: "auto",
    paddingBlock: 10,
    paddingInline: 12,
  },
  receiptPreviewProse: {
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    color: colors.ink,
  },
  // Labels in one column and what they say in the next, all from the same edge; a diff takes both.
  receiptChanges: {
    display: "grid",
    gridTemplateColumns: "fit-content(120px) minmax(0, 1fr)",
    columnGap: 12,
    rowGap: 6,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.ink,
  },
  receiptChange: {
    display: "contents",
  },
  receiptChangeLong: {
    gridColumn: "1 / -1",
    display: "flex",
    flexDirection: "column",
    gap: 4,
  },
  receiptChangeLabel: {
    color: colors.muted,
  },
  receiptChangeFrom: {
    color: colors.muted,
  },
  receiptChangeText: {
    whiteSpace: "pre-wrap",
    // No last line of one character.
    textWrap: "pretty",
    overflowWrap: "anywhere",
  },
  receiptPreviewDiffs: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
  },
  receiptPreviewChunk: {
    display: "flex",
    flexDirection: "column",
    borderRadius: radii.sm,
    overflow: "hidden",
    boxShadow: shadows.hairlineInset,
    fontFamily: typography.mono,
    fontSize: fontSize.code,
    lineHeight: lineHeight.code,
  },
  receiptPreviewLine: {
    display: "flex",
    gap: 6,
    paddingBlock: 2,
    paddingInline: 8,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  receiptPreviewLineAdd: {
    backgroundColor: `color-mix(in srgb, ${colors.ok} 11%, transparent)`,
    color: colors.ink,
  },
  receiptPreviewLineDel: {
    backgroundColor: colors.dangerSoft,
    color: colors.text,
  },
  receiptPreviewSign: {
    flexShrink: 0,
    userSelect: "none",
    fontWeight: 500,
  },
  receiptPreviewSignAdd: {
    color: colors.ok,
  },
  receiptPreviewSignDel: {
    color: colors.danger,
  },

  // What a search went to: one ground behind the whole item, with room around its words, that fades.
  msgJumpHighlight: {
    position: "relative",
    isolation: "isolate",
    "::before": {
      content: "''",
      position: "absolute",
      zIndex: -1,
      insetBlock: -4,
      insetInline: -10,
      borderRadius: radii.md,
      backgroundColor: `color-mix(in srgb, ${colors.accent} 10%, transparent)`,
      pointerEvents: "none",
      opacity: 0,
      animationName: { default: jumpFade, [REDUCED_MOTION]: "none" },
      animationDuration: "1800ms",
      animationTimingFunction: "ease-out",
    },
  },
  // Around the person's bubble it is an even edge, its corners about the bubble's own.
  msgJumpHighlightBubble: {
    "::before": { insetBlock: -5, insetInline: -5, borderRadius: `calc(${radii.xl} + 5px)` },
  },
  anchorReturnPill: {
    position: "absolute",
    left: "50%",
    bottom: 18,
    transform: "translateX(-50%)",
    zIndex: 6,
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    height: controlHeight.lg,
    paddingInline: 12,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.lineStrong,
    // It floats over the messages: both fills are opaque, or the text behind shows through.
    backgroundColor: {
      default: colors.panel,
      ":hover": colors.tray,
    },
    color: colors.strong,
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    fontWeight: 500,
    "--gooko-icon-stroke": 1.75,
    boxShadow: shadows.card,
    transitionProperty: "background-color, border-color",
    transitionDuration: motion.fast,
    transitionTimingFunction: "ease",
  },
  readOnlyBar: {
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingBlock: 12,
    paddingInline: 20,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.line,
    backgroundColor: colors.tray,
    color: colors.muted,
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
  },
});
