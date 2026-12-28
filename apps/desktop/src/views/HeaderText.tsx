// Words in a page's head, which end in "…" where the room ends. The head drags the window, and macOS tells the page
// nothing of a pointer over a part that does: words with something to say on hover give that up, as a cut text has (FullText.tsx).
import * as stylex from "@stylexjs/stylex";
import { useLayoutEffect, useRef, useState } from "react";
import { isCut } from "@/components/ui/cutText";
import type { XStyle } from "@/components/ui/sx";
import { Tooltip } from "@/components/ui/Tooltip";
import { shellStyles } from "./shell.styles.ts";

/** `heading`: the page's title. `tip`: more about it, to say on hover. */
export function HeaderText({ text, tip, heading = false, xstyle }: { text: string; tip?: string; heading?: boolean; xstyle?: XStyle }) {
  const ref = useRef<HTMLHeadingElement>(null);
  const [cut, setCut] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another text in the same room may be cut where the last was not
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setCut(isCut(el));
    measure();
    const resized = new ResizeObserver(measure);
    resized.observe(el);
    return () => resized.disconnect();
  }, [text]);
  const Tag = heading ? "h1" : "span";
  return (
    <Tooltip content={tip} side="bottom">
      <Tag ref={ref} {...stylex.props(xstyle, (cut || Boolean(tip)) && shellStyles.noDrag)} aria-description={tip}>
        {text}
      </Tag>
    </Tooltip>
  );
}
