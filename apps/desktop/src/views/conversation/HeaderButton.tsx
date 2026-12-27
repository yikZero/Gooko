// A button with words in a conversation's header (what runs, what changed), beside its icon buttons: as high as they are,
// as quiet at rest, and the same under the pointer and while what it opens is open.
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { Button, type ButtonProps } from "@/components/ui/Button";
import { colors } from "@/theme/tokens.stylex";

export function HeaderButton({ pressed, children, ...rest }: Omit<ButtonProps, "variant" | "size" | "xstyle"> & { pressed?: boolean; children?: ReactNode }) {
  return (
    <Button {...rest} variant="ghost" size="md" xstyle={[styles.button, pressed && styles.pressed]}>
      <span {...stylex.props(styles.words)}>{children}</span>
    </Button>
  );
}

const styles = stylex.create({
  button: {
    paddingInline: 8,
    fontWeight: 400,
    fontVariantNumeric: "tabular-nums",
    color: { default: colors.muted, ":hover:not(:disabled)": colors.ink },
  },
  words: { display: "flex", alignItems: "center", gap: 6 },
  pressed: { backgroundColor: colors.chipHover, color: colors.ink },
});
