import { ScrollArea as Base } from "@base-ui/react/scroll-area";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode, Ref } from "react";
import { focusRing } from "@/theme/tokens.stylex";
import { sx, type XStyle } from "./sx.ts";

export type ScrollAreaProps = {
  children: ReactNode;
  orientation?: "vertical" | "horizontal";
  /** Fade the edge that has more to scroll to. */
  fade?: boolean;
  maxHeight?: number | string;
  /** The content is at least as tall as the box and lays its children out in a column (a panel that fills). */
  fill?: boolean;
  "aria-label"?: string;
  viewportRef?: Ref<HTMLDivElement>;
  xstyle?: XStyle;
};

const FADE = 24;
const edge = (v: string) => `min(${FADE}px, var(${v}, 0px))`;
const FADE_Y = `linear-gradient(to bottom, transparent, black ${edge("--scroll-area-overflow-y-start")}, black calc(100% - ${edge("--scroll-area-overflow-y-end")}), transparent)`;
const FADE_X = `linear-gradient(to right, transparent, black ${edge("--scroll-area-overflow-x-start")}, black calc(100% - ${edge("--scroll-area-overflow-x-end")}), transparent)`;

/** A scrolling box with the scroll bar every other one has, that can fade the edge with more to scroll to. */
export function ScrollArea({ children, orientation = "vertical", fade = false, maxHeight, fill = false, viewportRef, xstyle, ...rest }: ScrollAreaProps) {
  const vertical = orientation === "vertical";
  return (
    <Base.Root className={sx(styles.root, xstyle)} style={maxHeight != null ? { maxHeight } : undefined}>
      <Base.Viewport
        ref={viewportRef}
        aria-label={rest["aria-label"]}
        role={rest["aria-label"] ? "region" : undefined}
        className={sx(styles.viewport, fade && (vertical ? styles.fadeY : styles.fadeX))}
        // Base UI scrolls both ways and hides the system's scroll bar for one of its own; here it is one axis, with the system's.
        style={{ overflowX: vertical ? "hidden" : "auto", overflowY: vertical ? "auto" : "hidden", scrollbarWidth: "thin" }}
      >
        {/* Base UI makes the content at least as wide as itself; a vertical one stays the viewport's width. */}
        <Base.Content className={sx(fill && styles.contentFill)} style={vertical ? { minWidth: 0 } : undefined}>
          {children}
        </Base.Content>
      </Base.Viewport>
    </Base.Root>
  );
}

const styles = stylex.create({
  root: { position: "relative", display: "flex", flexDirection: "column", minWidth: 0, minHeight: 0, overflow: "hidden" },
  viewport: {
    flex: "1 1 auto",
    minWidth: 0,
    minHeight: 0,
    borderRadius: "inherit",
    overscrollBehavior: "contain",
    outline: { default: "none", ":focus-visible": focusRing.line },
    outlineOffset: focusRing.inside,
  },
  fadeY: { maskImage: FADE_Y },
  fadeX: { maskImage: FADE_X },
  contentFill: { display: "flex", flexDirection: "column", minHeight: "100%" },
});
