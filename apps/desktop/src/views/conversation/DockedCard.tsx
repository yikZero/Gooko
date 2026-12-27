// A card docked above the composer (a question, a secret, a sign-in).
import * as stylex from "@stylexjs/stylex";
import { type ReactNode, useEffectEvent, useLayoutEffect, useRef } from "react";
import { conversationStyles } from "./conversation.styles.ts";

/** Leaving with the focus in it (answered, sent, put off), it hands that on instead of dropping it: `onFocusLeft`. */
export function DockedCard({ onFocusLeft, children }: { onFocusLeft: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const handOn = useEffectEvent(onFocusLeft);
  useLayoutEffect(() => {
    const el = box.current;
    // This cleanup runs while the card is still in the document.
    return () => {
      if (!el?.contains(document.activeElement)) return;
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) handOn();
      });
    };
  }, []);
  return (
    <div ref={box} {...stylex.props(conversationStyles.decisionDock)}>
      {children}
    </div>
  );
}
