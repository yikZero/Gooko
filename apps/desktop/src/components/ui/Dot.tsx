import * as stylex from "@stylexjs/stylex";
import { colors } from "@/theme/tokens.stylex";
import type { XStyle } from "./sx.ts";

/**
 * What a dot says, the same wherever one shows and the same as on iOS (`AlertTone`): `new`, in gray, a reply not
 * read yet; `wait`, in amber, it has stopped and goes on only once they act. `ok` and `idle` ask for nothing (docs/design-system.md §3).
 */
export type DotTone = "new" | "wait" | "ok" | "idle";

/** The 6 px dot before a title or a line of text. Drawn only: what it says is said in words by what holds it. */
export function Dot({ tone, xstyle }: { tone: DotTone; xstyle?: XStyle }) {
  return <span aria-hidden="true" {...stylex.props(styles.dot, TONE[tone], xstyle)} />;
}

const styles = stylex.create({
  dot: { display: "block", flexShrink: 0, width: 6, height: 6, borderRadius: "50%" },
});

const TONE = stylex.create({
  new: { backgroundColor: colors.dotNew },
  wait: { backgroundColor: colors.dotWait },
  ok: { backgroundColor: colors.ok },
  idle: { backgroundColor: colors.faint },
});
