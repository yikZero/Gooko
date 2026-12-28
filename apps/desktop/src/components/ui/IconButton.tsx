import * as stylex from "@stylexjs/stylex";
import type { ComponentPropsWithRef } from "react";
import type { IconSize } from "@/icon";
import { colors, controlHeight, layout, motion } from "@/theme/tokens.stylex";
import { Glyph, type GlyphSource } from "./glyph.tsx";
import { withClass, type XStyle } from "./sx.ts";
import { Tooltip } from "./Tooltip.tsx";

export type IconButtonProps = Omit<ComponentPropsWithRef<"button">, "children"> & {
  icon: GlyphSource;
  /** What the button does: its accessible name, and its tooltip unless `title=""` (a trigger that says it itself, a plain close). */
  label: string;
  /** sm: 24 × 24 · md: 28 × 28 */
  size?: "sm" | "md";
  iconSize?: IconSize;
  /** A toggle: sets aria-pressed and keeps it looking pressed while true. */
  pressed?: boolean;
  /** What it does is under way (a refresh): the icon turns, and it cannot be pressed. */
  loading?: boolean;
  xstyle?: XStyle;
};

/** A square, quiet button that is only an icon; a soft wash on hover. */
export function IconButton({
  icon,
  label,
  size = "md",
  iconSize = 16,
  pressed,
  loading,
  disabled,
  title,
  className,
  xstyle,
  type = "button",
  ...rest
}: IconButtonProps) {
  const tip = title ?? label;
  const button = (
    <button
      type={type}
      disabled={disabled || loading}
      {...rest}
      {...withClass(className, stylex.props(styles.button, size === "sm" && styles.sm, pressed && styles.pressed, xstyle))}
      aria-label={label}
      aria-pressed={pressed}
    >
      <span {...stylex.props(styles.icon, loading && styles.turning)} style={{ width: iconSize, height: iconSize }} aria-hidden="true">
        <Glyph icon={icon} size={iconSize} />
      </span>
    </button>
  );
  return tip ? <Tooltip content={tip}>{button}</Tooltip> : button;
}

const turn = stylex.keyframes({ to: { transform: "rotate(1turn)" } });

const ENABLED_HOVER = ":hover:not(:disabled)";

const styles = stylex.create({
  button: {
    // An icon alone keeps the regular line in a row that sets another.
    "--gooko-icon-stroke": 1.5,
    position: "relative",
    display: "inline-grid",
    placeItems: "center",
    flex: "none",
    width: controlHeight.md,
    height: controlHeight.md,
    padding: 0,
    margin: 0,
    borderWidth: 0,
    borderRadius: 6,
    backgroundColor: { default: "transparent", [ENABLED_HOVER]: colors.wash },
    color: { default: colors.muted, [ENABLED_HOVER]: colors.ink },
    font: "inherit",
    transform: { default: null, ":active:not(:disabled)": "scale(0.94)" },
    opacity: { default: null, ":disabled": 0.4 },
    transitionProperty: "background-color, color, transform, opacity",
    transitionDuration: `${motion.fast}, ${motion.fast}, ${motion.base}, ${motion.fast}`,
    transitionTimingFunction: `ease, ease, ${layout.ease}, ease`,
  },
  sm: { width: controlHeight.sm, height: controlHeight.sm },
  pressed: { backgroundColor: colors.chipHover, color: colors.ink },
  icon: { display: "grid", placeItems: "center", pointerEvents: "none" },
  turning: {
    animationName: { default: turn, "@media (prefers-reduced-motion: reduce)": "none" },
    animationDuration: "850ms",
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
  },
});
