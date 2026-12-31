// Two or three facts on one line ("Task reported back   Worked for 52s"), set apart by room and never by "·"
// (docs/design-system.md §3). Room is nothing to a screen reader, and copied it is gone: between them stands a comma
// that is not drawn.
import * as stylex from "@stylexjs/stylex";
import { useUi } from "@/uiText";

/** The comma before a fact that something else sets apart (a color, a place of its own on the line). */
export function FactPause() {
  const ui = useUi();
  return <span {...stylex.props(styles.pause)}>{ui.factJoin}</span>;
}

export function Facts({ of }: { of: readonly (string | false | undefined)[] }) {
  const [first, ...rest] = of.filter((fact) => fact);
  return (
    <>
      {first}
      {rest.map((fact) => (
        <span key={fact || ""} {...stylex.props(styles.next)}>
          <FactPause />
          {fact}
        </span>
      ))}
    </>
  );
}

const styles = stylex.create({
  next: { marginInlineStart: 12 },
  // No line height either: a line box around letters this small would hang below the line and make it higher.
  pause: { fontSize: 0, lineHeight: 0 },
});
