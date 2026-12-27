// Where first-run setup is, at the top of the page: a bar a step. The count in words is for screen readers.

import * as stylex from "@stylexjs/stylex";
import { colors, layout, motion } from "@/theme/tokens.stylex";
import { useT } from "../../i18n.ts";

/**
 * This computer (or the pairing), the account, the first conversation; two of them for who never saw the first, because
 * Gooko was already running here. A git or proxy question belongs to the step it serves, so the count never changes.
 */
export interface SetupStage {
  readonly at: number;
  readonly of: 2 | 3;
}

export function StepBars({ stage: { at, of } }: { stage: SetupStage }) {
  const t = useT();
  return (
    <div role="img" aria-label={t("onboarding.progress", { step: at, total: of })} {...stylex.props(styles.bars)}>
      {Array.from({ length: of }, (_, i) => (
        <span key={i} {...stylex.props(styles.bar, i < at && styles.barReached)} />
      ))}
    </div>
  );
}

const styles = stylex.create({
  // An even height over bars of 3 px: in the middle of the top bar they would be drawn between two pixels.
  bars: { display: "flex", alignItems: "flex-end", gap: 4, height: 4 },
  bar: {
    width: 22,
    height: 3,
    borderRadius: 2,
    backgroundColor: colors.line,
    transitionProperty: "background-color",
    transitionDuration: motion.panel,
    transitionTimingFunction: layout.ease,
  },
  // One color for how far it is: green would say a result, and three grounds in a row read as three meanings.
  barReached: { backgroundColor: colors.strong },
});
