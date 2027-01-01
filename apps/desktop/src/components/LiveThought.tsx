// What is being thought, in a box that keeps its height and follows the newest words.
import * as stylex from "@stylexjs/stylex";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { layout, lineHeight, motion } from "@/theme/tokens.stylex";
import type { GookoClient } from "../client.ts";
import { chatScrollOf } from "../views/conversation/chatScroll.ts";
import { ThoughtText } from "./StepDetail.tsx";

const isAtEnd = (el: HTMLElement) => el.scrollHeight - el.clientHeight - el.scrollTop < 24;
const hasSelection = (el: HTMLElement) => {
  const selection = document.getSelection();
  return selection !== null && !selection.isCollapsed && selection.containsNode(el, true);
};

/**
 * `reads`: whether its reader stopped at a place of their own in it: scrolled up, or some of it selected. `onEnd`: they
 * are at its end again.
 */
export function LiveThought({
  text,
  reads,
  onEnd,
  client,
}: {
  text: string;
  reads: RefObject<(() => boolean) | undefined>;
  onEnd: () => void;
  client: GookoClient;
}) {
  const box = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const follows = useRef(true);
  const [fade, setFade] = useState({ top: false, bottom: false });
  const place = () => {
    const el = box.current;
    if (!el) return;
    if (follows.current && !hasSelection(el)) el.scrollTop = el.scrollHeight;
    const top = el.scrollTop > 1;
    const bottom = el.scrollHeight - el.clientHeight - el.scrollTop > 1;
    setFade((prev) => (prev.top === top && prev.bottom === bottom ? prev : { top, bottom }));
  };
  const placeRef = useRef(place);
  useLayoutEffect(() => {
    placeRef.current = place;
  });
  useLayoutEffect(() => {
    const sizes = new ResizeObserver(() => placeRef.current());
    sizes.observe(box.current!);
    sizes.observe(content.current!);
    return () => sizes.disconnect();
  }, []);
  // Who selected some of it is done with it once nothing is selected.
  const onEndRef = useRef(onEnd);
  useLayoutEffect(() => {
    onEndRef.current = onEnd;
  });
  useEffect(() => {
    let selected = false;
    const onSelect = () => {
      const was = selected;
      selected = box.current !== null && hasSelection(box.current);
      if (was === selected || !follows.current) return;
      holdsRef.current(selected);
      if (was) onEndRef.current();
    };
    document.addEventListener("selectionchange", onSelect);
    return () => document.removeEventListener("selectionchange", onSelect);
  }, []);
  // Who stops to read in it has the conversation stand still around it, and go on as before when they are done or close it.
  const holdsRef = useRef<(reads: boolean) => void>(() => {});
  useLayoutEffect(() => {
    const scroll = box.current ? chatScrollOf(box.current) : undefined;
    let held = false;
    const holds = (reads: boolean) => {
      // Who had scrolled away in the conversation before is left there.
      if (reads ? !scroll?.following : !held) return;
      held = reads;
      scroll?.tell(reads ? { type: "toggled" } : { type: "toggleSettled", dist: scroll.dist });
    };
    holdsRef.current = holds;
    return () => holds(false);
  }, []);
  useLayoutEffect(() => {
    reads.current = () => box.current !== null && (!follows.current || hasSelection(box.current));
    return () => {
      reads.current = undefined;
    };
  }, [reads]);
  const onScroll = () => {
    const el = box.current!;
    const isFollowing = isAtEnd(el);
    const isSelected = hasSelection(el);
    if (isFollowing !== follows.current && !isSelected) holdsRef.current(!isFollowing);
    const isBack = isFollowing && !follows.current && !isSelected;
    follows.current = isFollowing;
    place();
    if (isBack) onEnd();
  };
  return (
    <div ref={box} data-live-thought="" onScroll={onScroll} {...stylex.props(styles.box, styles.fades(fade.top, fade.bottom))}>
      <div ref={content}>
        <ThoughtText text={text} client={client} xstyle={styles.text} />
      </div>
    </div>
  );
}

const styles = stylex.create({
  box: {
    maxHeight: "min(200px, 40vh)",
    marginBottom: 6,
    overflowY: "auto",
    overscrollBehavior: "contain",
    scrollbarWidth: "none",
    overflowAnchor: "none",
  },
  text: { paddingInline: 0, lineHeight: lineHeight.body },
  // The fades grow and shrink (registered lengths in base.css) instead of switching on and off.
  fades: (top: boolean, bottom: boolean) => ({
    "--gooko-fade-top": top ? "20px" : "0px",
    "--gooko-fade-bottom": bottom ? "20px" : "0px",
    maskImage: "linear-gradient(to bottom, transparent 0, black var(--gooko-fade-top), black calc(100% - var(--gooko-fade-bottom)), transparent 100%)",
    transitionProperty: "--gooko-fade-top, --gooko-fade-bottom",
    transitionDuration: motion.panel,
    transitionTimingFunction: layout.ease,
  }),
});
