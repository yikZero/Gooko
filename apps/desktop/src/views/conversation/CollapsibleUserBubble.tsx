// Collapsible user message bubble: folds tall pasted logs/prompts past ~10 rendered lines with a soft bubble-matched
// fade. "Show all" stands on it in line with the text, without a box, and the whole faded strip opens it (iOS puts the
// words in a pill). Zero overhead for short messages.

import * as stylex from "@stylexjs/stylex";
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { TextButton } from "@/components/ui/TextButton";
import type { GookoClient } from "../../client.ts";
import { BubbleMarkdown } from "../../components/BubbleMarkdown.tsx";
import { useT } from "../../i18n.ts";
import { foldedHead, mightNeedUserMessageCollapse, shouldCollapseUserMessageHeight } from "../../turnFolding.ts";
import { chatScrollOf, JUMP_HEADER_ROOM } from "./chatScroll.ts";
import { conversationStyles as styles } from "./conversation.styles.ts";
import { usePersistedOpen } from "./expandState.tsx";

export interface CollapsibleUserBubbleProps {
  readonly client: GookoClient;
  readonly text: string;
  readonly fromAssistant?: boolean;
  readonly highlighted?: boolean;
  readonly stateKey?: string;
}

export const CollapsibleUserBubble = memo(function CollapsibleUserBubble({ client, text, fromAssistant, highlighted, stateKey }: CollapsibleUserBubbleProps) {
  const t = useT();
  const candidate = mightNeedUserMessageCollapse(text);
  const [tall, setTall] = useState(false);
  const [expanded, setExpanded] = usePersistedOpen(stateKey);
  const bubbleRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLDivElement>(null);

  // Measure synchronously before paint so tall messages never flash uncollapsed, and re-measure on pane resize.
  // biome-ignore lint/correctness/useExhaustiveDependencies: text changes can alter rendered scrollHeight
  useLayoutEffect(() => {
    if (!candidate) {
      setTall(false);
      return;
    }
    const el = textRef.current;
    if (!el) return;
    const measure = () => {
      const next = shouldCollapseUserMessageHeight(el.scrollHeight);
      setTall((prev) => (prev === next ? prev : next));
    };
    measure();
    if (typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [candidate, text]);

  const head = foldedHead(text);
  const collapsible = tall || head.length < text.length;

  // Auto-expand when jumped to via search so matched lines inside the folded region become immediately visible.
  useEffect(() => {
    if (highlighted && collapsible) setExpanded(true);
  }, [highlighted, collapsible, setExpanded]);

  const collapsed = collapsible && !expanded;

  const handleToggle = () => {
    if (expanded) {
      setExpanded(false);
      // If the reader scrolled far down an expanded message before collapsing it, pull the bubble's top back into view.
      requestAnimationFrame(() => {
        const bubble = bubbleRef.current;
        if (!bubble) return;
        const scroller = bubble.closest("[data-chat-scroll]");
        if (!scroller) return;
        const top = bubble.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
        if (top < 16) chatScrollOf(bubble)?.correct(top - JUMP_HEADER_ROOM);
      });
    } else {
      setExpanded(true);
    }
  };

  const toggle = (
    <TextButton
      size="md"
      aria-expanded={expanded}
      onClick={handleToggle}
      xstyle={[styles.msgUserToggle, collapsed ? styles.msgUserToggleOver : styles.msgUserToggleUnder]}
    >
      {expanded ? t("tool.showLess") : t("tool.showAll")}
    </TextButton>
  );

  return (
    <div ref={bubbleRef} {...stylex.props(styles.msgUser, fromAssistant && styles.msgUserFromAssistant)}>
      <div ref={textRef} {...stylex.props(styles.msgUserText, collapsed && styles.msgUserTextCollapsed)}>
        <BubbleMarkdown client={client}>{collapsed ? head : text}</BubbleMarkdown>
        {collapsed && <div aria-hidden="true" {...stylex.props(styles.msgUserFade, fromAssistant && styles.msgUserFadeFromAssistant)} />}
        {collapsed && toggle}
      </div>
      {collapsible && expanded && toggle}
    </div>
  );
});
