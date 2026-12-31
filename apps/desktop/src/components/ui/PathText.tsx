import * as stylex from "@stylexjs/stylex";
import { colors, typography } from "@/theme/tokens.stylex";
import type { XStyle } from "./sx.ts";

export type PathTextProps = {
  /** As it is written here; `~` may stand for the home folder. */
  path: string;
  /** The same path unshortened, for the tip. */
  full?: string;
  xstyle?: XStyle;
};

const WIDE = /[\u2e80-\u{10ffff}]|\p{Emoji_Presentation}/u;

/** How wide `text` is in the code font: a Latin letter is `1ch`, a Chinese character `1em`, an emoji a little more. */
function widthOf(text: string): string {
  let ch = 0;
  let em = 0;
  for (const letter of text) {
    if (!WIDE.test(letter)) ch += 1;
    else em += letter.length > 1 || letter < "\u2e80" ? 1.4 : 1;
  }
  return `${ch}ch + ${em}em`;
}

/** What is left beside `name`: whole letters, or the last part of one would stand empty between "…" and the name. */
function roomBeside(name: string, folders: string): string {
  const left = `100% - (${widthOf(name)})`;
  // Not where the letters differ in width: folders that fit would lose their last one. The 0.02 px are what the browser rounds off.
  return WIDE.test(folders) ? `max(2ch, calc(${left}))` : `max(2ch, round(down, ${left} + 0.02px, 1ch))`;
}

/**
 * A path on one line. Where it is too long, its middle gives way to "…": the file or folder it leads to stays in view.
 * The folders before it are an inline box, not a flex item, so that what is selected, copied or read aloud is the path in
 * one piece, without a line break before its end.
 */
export function PathText({ path, full = path, xstyle }: PathTextProps) {
  const end = path.lastIndexOf("/", path.length - 2);
  const name = path.slice(Math.max(end, 0));
  const folders = path.slice(0, Math.max(end, 0));
  return (
    <span {...stylex.props(styles.path, xstyle)} data-full-text={full}>
      {folders && <span {...stylex.props(styles.folders, styles.beside(roomBeside(name, folders)))}>{folders}</span>}
      {name}
    </span>
  );
}

const styles = stylex.create({
  path: {
    display: "block",
    minWidth: 0,
    overflow: "hidden",
    // Only for a name that is too long by itself.
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    userSelect: "text",
    fontFamily: typography.mono,
    color: colors.muted,
  },
  folders: {
    display: "inline-block",
    overflow: "hidden",
    textOverflow: "ellipsis",
    verticalAlign: "bottom",
    // A hair more room than the letters take: rounded off, as many as were counted would not fit. In percent, it does not
    // count in the width the path asks for; on a wide line it would cut into the first letter.
    textIndent: "max(-0.5px, -0.2%)",
  },
  beside: (maxWidth: string) => ({ maxWidth }),
});
