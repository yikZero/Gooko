import * as stylex from "@stylexjs/stylex";
import { type CSSProperties, useLayoutEffect, useRef, useState } from "react";
import { colors, focusRing, fontSize, lineHeight, radii, shadows, typography } from "@/theme/tokens.stylex";
import { useHighlightedLines } from "../../codeHighlighter.ts";
import { CodeHead, CopyCodeButton, useCodeTitle } from "./CodeHead.tsx";
import { withClass, type XStyle } from "./sx.ts";

export type CodeBlockProps = {
  code: string;
  /** Colored by Shiki once its grammar loads (plain text meanwhile, for a log, or a file over 128 KB). */
  language?: string;
  filename?: string;
  showLineNumbers?: boolean;
  /** Long lines wrap instead of scrolling sideways (logs). */
  wrap?: boolean;
  maxHeight?: number | string;
  copyable?: boolean;
  onCopy?: (code: string) => void;
  className?: string;
  style?: CSSProperties;
  xstyle?: XStyle;
};

/** Code or a log in a quiet frame: a line with its name and a copy button, line numbers that stay put. */
export function CodeBlock({
  code,
  language,
  filename,
  showLineNumbers = false,
  wrap = false,
  maxHeight,
  copyable = true,
  onCopy,
  className,
  style,
  xstyle,
}: CodeBlockProps) {
  const shown = code.replace(/\r\n?/g, "\n").replace(/\n$/, "");
  const highlighted = useHighlightedLines(shown, language);
  const lines = shown.split("\n");
  const title = useCodeTitle(language, filename);
  const scroller = useRef<HTMLDivElement>(null);
  const [scrolls, setScrolls] = useState(false);

  // A box that scrolls can be reached with the keyboard.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure when what decides the size changes
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const check = () => setScrolls(el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, [shown, wrap, maxHeight, showLineNumbers]);

  const digits = String(lines.length).length;

  return (
    <figure {...withClass(className, stylex.props(styles.figure, xstyle))} style={style}>
      <figcaption>
        <CodeHead language={language} filename={filename}>
          {copyable && <CopyCodeButton code={code} onCopy={onCopy} />}
        </CodeHead>
      </figcaption>
      {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: the label goes with the region role, both only while it scrolls */}
      <div
        ref={scroller}
        {...stylex.props(styles.scroll)}
        style={maxHeight != null ? { maxHeight } : undefined}
        tabIndex={scrolls ? 0 : undefined}
        role={scrolls ? "region" : undefined}
        aria-label={scrolls ? title : undefined}
      >
        <pre {...stylex.props(styles.pre)} dir="ltr">
          <code {...stylex.props(styles.code, wrap && styles.codeWrap)}>
            {lines.map((line, i) => (
              <span key={i} {...stylex.props(styles.line, showLineNumbers && styles.lineNumbered)}>
                {showLineNumbers && (
                  <span {...stylex.props(styles.number)} style={{ minWidth: `calc(${digits}ch + 24px)` }} aria-hidden="true">
                    {i + 1}
                  </span>
                )}
                <span {...stylex.props(styles.text, wrap && styles.textWrap)}>
                  {highlighted
                    ? highlighted[i]?.map((span, j) => (
                        <span key={j} style={span.style}>
                          {span.content}
                        </span>
                      ))
                    : line}
                </span>
              </span>
            ))}
          </code>
        </pre>
      </div>
    </figure>
  );
}

const styles = stylex.create({
  figure: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    margin: 0,
    overflow: "hidden",
    borderRadius: radii.md,
    backgroundColor: colors.card,
    boxShadow: shadows.hairline,
    color: colors.ink,
    fontFamily: typography.sans,
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
  },
  scroll: {
    position: "relative",
    flex: "1 1 auto",
    minWidth: 0,
    minHeight: 0,
    overflow: "auto",
    overscrollBehaviorX: "contain",
    scrollbarWidth: "thin",
    outline: { default: null, ":focus-visible": focusRing.line },
    outlineOffset: focusRing.inside,
  },
  pre: {
    margin: 0,
    paddingBlock: 10,
    paddingInline: 0,
    fontFamily: typography.mono,
    fontSize: fontSize.code,
    lineHeight: lineHeight.code,
    color: colors.ink,
    tabSize: 2,
    textAlign: "left",
  },
  code: { display: "block", width: "max-content", minWidth: "100%", font: "inherit" },
  codeWrap: { width: "auto" },
  line: { display: "flex", minHeight: 20, paddingBlock: 0, paddingInline: 12 },
  lineNumbered: { paddingInlineStart: 0 },
  number: {
    position: "sticky",
    left: 0,
    zIndex: 1,
    flex: "none",
    paddingInlineStart: 12,
    paddingInlineEnd: 12,
    backgroundColor: colors.card,
    color: colors.faint,
    textAlign: "right",
    fontVariantNumeric: "tabular-nums",
    userSelect: "none",
  },
  text: { flex: "1 0 auto", whiteSpace: "pre" },
  textWrap: { flex: "1 1 auto", minWidth: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
});
