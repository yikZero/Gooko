import { Tooltip as Base } from "@base-ui/react/tooltip";
import * as stylex from "@stylexjs/stylex";
import { type ReactElement, type ReactNode, useState } from "react";
import { colors } from "@/theme/tokens.stylex";
import { cutTextIn } from "./cutText.ts";
import { away, floatingStyles, tooltipAway } from "./floating.tsx";
import { type Line, lineAt } from "./lineAt.ts";
import { sx, type XStyle } from "./sx.ts";

export type TooltipProps = {
  /** Text of the trigger that its styles cut stands above this, whole. */
  content: ReactNode;
  /** A key or chord shown after the text (⌘K). */
  shortcut?: string;
  /** The trigger: an element that takes a ref and spreads the props it is given. */
  children: ReactElement;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  /** How long the pointer must be still, where the usual wait is too short: rows one passes over. */
  delay?: number;
  disabled?: boolean;
  xstyle?: XStyle;
};

/**
 * How long the pointer must be still over a control. It counts from the last move, not from when the pointer came: a
 * long wait starts again with every small move of the hand and feels like seconds.
 */
const REST_MS = 150;

/** Waits and grouping for every tooltip in the window: once one is open, the next shows at once. */
export function TooltipProvider({ children }: { children: ReactNode }) {
  return (
    <Base.Provider delay={REST_MS} closeDelay={0} timeout={300}>
      {children}
    </Base.Provider>
  );
}

/**
 * Focus given back to the trigger by something closing (a menu after Escape or a pick, a popover): it came from an
 * element on its way out or already gone. A tooltip opening then would take the next Escape (meant for the dialog the
 * menu sat in) and show a label the person didn't ask for.
 */
function focusReturned(event: Event | undefined) {
  const from = (event as FocusEvent | undefined)?.relatedTarget;
  return !(from instanceof Element) || !from.isConnected || from.closest("[data-ending-style]") != null;
}

/** The dark label itself: every tip in the window has this look and way in and out. */
export function TooltipPopup({
  children,
  shortcut,
  xstyle,
  ...place
}: Pick<TooltipProps, "shortcut" | "side" | "align" | "xstyle"> & { children: ReactNode; anchor?: Element | Line }) {
  return (
    <Base.Portal>
      <Base.Positioner {...place} sideOffset={6} collisionPadding={8} className={sx(floatingStyles.positioner)}>
        <Base.Popup
          className={(s) => sx(floatingStyles.tooltip, away(s) && tooltipAway[s.side as keyof typeof tooltipAway], s.instant != null && styles.instant, xstyle)}
        >
          <span {...stylex.props(styles.text)} dir="auto">
            {children}
          </span>
          {shortcut && <kbd {...stylex.props(styles.keys)}>{shortcut}</kbd>}
        </Base.Popup>
      </Base.Positioner>
    </Base.Portal>
  );
}

/**
 * A small dark label for one control: on hover after a short wait, at once under keyboard focus; gone on Escape,
 * on leave and on a click. Never put buttons or links in it.
 */
export function Tooltip({ content, shortcut, children, side = "top", align = "center", delay, disabled, xstyle }: TooltipProps) {
  const [cut, setCut] = useState<string>();
  const [line, setLine] = useState<Line>();
  const off = disabled || content == null || typeof content === "boolean" || content === "";
  const saysCut = cut !== undefined && typeof content === "string" && content.includes(cut);
  return (
    <Base.Root
      disabled={off}
      onOpenChange={(open, details) => {
        if (!open) return;
        const { event, reason, trigger } = details;
        if (reason === "trigger-focus" && focusReturned(event)) return details.cancel();
        setCut(trigger && cutTextIn(trigger));
        setLine(trigger && lineAt(trigger, event instanceof MouseEvent ? event.clientY : undefined));
      }}
    >
      {/* `data-tip`: the full text of what is cut (FullText.tsx) leaves this one to its own tip. */}
      <Base.Trigger render={children} delay={delay} data-tip={off ? undefined : ""} />
      <TooltipPopup anchor={line} side={side} align={align} shortcut={shortcut} xstyle={xstyle}>
        {!saysCut && cut && <span {...stylex.props(styles.cut)}>{cut}</span>}
        {content}
      </TooltipPopup>
    </Base.Root>
  );
}

const styles = stylex.create({
  instant: { transitionDuration: "0s" },
  text: { minWidth: 0, overflowWrap: "anywhere" },
  cut: { display: "block" },
  keys: {
    flex: "none",
    margin: 0,
    font: "inherit",
    fontFeatureSettings: '"tnum"',
    letterSpacing: "0.02em",
    color: colors.onTooltip,
    opacity: 0.6,
    whiteSpace: "nowrap",
  },
});
