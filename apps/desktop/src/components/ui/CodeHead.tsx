import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { Icon } from "@/icon";
import { IconCheckmark1, IconSquareBehindSquare1 } from "@/icons/central";
import { colors, fontSize, layout, lineHeight, motion, typography } from "@/theme/tokens.stylex";
import { useUi } from "@/uiText";
import FILE_ICONS from "../../../../../src/shared/file-icons.json";
import { type CodeMark, codeLanguage } from "../../codeLanguage.ts";
import { Tooltip } from "./Tooltip.tsx";
import { useCopyFeedback } from "./useCopyFeedback.ts";

function LanguageMark({ mark }: { mark: CodeMark | undefined }) {
  // The page with brackets has room around it on its grid.
  const size = mark ? (mark.size ?? 14) : 16;
  return (
    <svg
      {...stylex.props(styles.mark)}
      style={mark?.color ? { color: `light-dark(${mark.color}, ${mark.dark ?? mark.color})` } : undefined}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden="true"
    >
      {mark ? (
        <>
          {mark.plate && <path d={mark.plate.path} fill={mark.plate.color} />}
          <path d={mark.path} fill="currentColor" />
        </>
      ) : (
        <path
          d={FILE_ICONS.marks.code.line}
          fill="none"
          stroke="currentColor"
          strokeWidth={FILE_ICONS.strokeWidth}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

/** What a code block is called: its file's name, else its language's. */
export function useCodeTitle(language?: string, filename?: string): string {
  const labels = useUi();
  const { name, plain } = codeLanguage(language, filename);
  return filename || name || (plain ? labels.plainText : labels.code);
}

/** The line over every piece of code: the language's mark, a title, and what can be done with it at the right. */
export function CodeHead({ language, filename, folder, children }: { language?: string; filename?: string; folder?: string; children?: ReactNode }) {
  const title = useCodeTitle(language, filename);
  return (
    <div {...stylex.props(styles.head)} data-code-head="">
      <span {...stylex.props(styles.slot)}>
        <LanguageMark mark={codeLanguage(language, filename).mark} />
      </span>
      <span {...stylex.props(styles.title)} data-full-text={folder ? `${folder}/${title}` : undefined}>
        <span {...stylex.props(styles.name)}>{title}</span>
        {folder && <span {...stylex.props(styles.folder)}>{folder}</span>}
      </span>
      {children && <span {...stylex.props(styles.actions)}>{children}</span>}
    </div>
  );
}

/** Copies the code, or what `label` says; its icon is a check for a moment. */
export function CopyCodeButton({ code, label: copyLabel, onCopy }: { code: string; label?: string; onCopy?: (code: string) => void }) {
  const labels = useUi();
  const { copied, copy } = useCopyFeedback();
  const label = copied ? labels.copied : (copyLabel ?? labels.copyCode);
  return (
    <>
      <Tooltip content={label}>
        <button
          type="button"
          {...stylex.props(styles.copy, copied && styles.copied)}
          aria-label={label}
          onClick={() => void copy(code).then((ok) => ok && onCopy?.(code))}
        >
          <span {...stylex.props(styles.copyIcon, copied && styles.copyIconOut)}>
            <Icon icon={IconSquareBehindSquare1} />
          </span>
          <span {...stylex.props(styles.copyIcon, !copied && styles.copyIconOut)}>
            <Icon icon={IconCheckmark1} />
          </span>
        </button>
      </Tooltip>
      {/* Screen readers hear the copy; the button's new name alone isn't announced. */}
      <span {...stylex.props(styles.sr)} role="status">
        {copied ? labels.copied : ""}
      </span>
    </>
  );
}

const styles = stylex.create({
  head: {
    position: "relative",
    display: "flex",
    flex: "none",
    alignItems: "center",
    gap: 8,
    height: 36,
    boxSizing: "border-box",
    paddingBlock: 0,
    paddingInlineStart: 12,
    paddingInlineEnd: 6,
    backgroundColor: colors.blockHead,
    boxShadow: `inset 0 -0.5px 0 ${colors.blockLine}`,
    fontFamily: typography.mono,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.muted,
  },
  // One width for all, so the titles stand in one line; a wide mark goes a little past it.
  slot: { display: "grid", flex: "none", placeItems: "center", width: 14, height: 16, justifyContent: "center" },
  mark: { display: "block", flex: "none", color: colors.muted },
  // The folder gives way first, then the name.
  title: { userSelect: "text", display: "flex", flex: 1, minWidth: 0, gap: 8, whiteSpace: "nowrap" },
  name: { flex: "0 1 auto", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", fontWeight: 500 },
  folder: { flex: "0 9999 auto", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", color: colors.faint },
  actions: { display: "flex", flex: "none", alignItems: "center", gap: 2 },
  copy: {
    position: "relative",
    display: "grid",
    flex: "none",
    placeItems: "center",
    width: 24,
    height: 24,
    padding: 0,
    borderWidth: 0,
    borderRadius: 6,
    backgroundColor: { default: "transparent", ":hover": colors.wash },
    color: { default: colors.muted, ":hover": colors.ink },
    transitionProperty: "background-color, color",
    transitionDuration: motion.fast,
  },
  copied: { color: colors.ink },
  copyIcon: {
    position: "absolute",
    display: "grid",
    transitionProperty: "opacity, transform",
    transitionDuration: `${motion.base}, ${motion.panel}`,
    transitionTimingFunction: `ease, ${layout.ease}`,
  },
  copyIconOut: { opacity: 0, transform: "scale(0.7)" },
  sr: { position: "absolute", width: 1, height: 1, overflow: "hidden", clipPath: "inset(50%)", whiteSpace: "nowrap" },
});
