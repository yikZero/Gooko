import * as stylex from "@stylexjs/stylex";
import type { ComponentPropsWithRef, ReactNode } from "react";
import { colors, focusRing, fontSize, lineHeight, radii, shadows } from "@/theme/tokens.stylex";
import { Card } from "./Card.tsx";
import { FoldChevron } from "./Fold.tsx";
import { withClass, type XStyle } from "./sx.ts";

export type FoldHeadProps = Omit<ComponentPropsWithRef<"button">, "type"> & { open: boolean; xstyle?: XStyle };

/** A row across a card that opens what stands under it: its words at the start, the chevron at the end. */
export function FoldHead({ open, className, xstyle, children, ...rest }: FoldHeadProps) {
  return (
    <button type="button" {...rest} aria-expanded={open} {...withClass(className, stylex.props(styles.head, xstyle))}>
      <span>{children}</span>
      <FoldChevron open={open} down />
    </button>
  );
}

export type FoldBoxProps = {
  title: ReactNode;
  open: boolean;
  onToggle: () => void;
  headXstyle?: XStyle;
  children: ReactNode;
};

/** The part of a form that most people leave as it is, in a gray box: only its title until it is opened. */
export function FoldBox({ title, open, onToggle, headXstyle, children }: FoldBoxProps) {
  return (
    <Card quiet flush xstyle={styles.box}>
      <FoldHead open={open} xstyle={headXstyle} onClick={onToggle}>
        {title}
      </FoldHead>
      {open && children}
    </Card>
  );
}

const styles = stylex.create({
  box: { boxShadow: shadows.hairlineInset },
  head: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    width: "100%",
    paddingBlock: 10,
    paddingInline: 12,
    borderWidth: 0,
    // The ring of the keys goes around the box's own corners, which cut it.
    borderRadius: { default: 0, ":focus-visible": radii.md },
    backgroundColor: "transparent",
    color: { default: colors.muted, ":hover": colors.ink },
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    fontWeight: 500,
    textAlign: "start",
    outlineOffset: focusRing.inside,
  },
});
