// When a turn that is over folds into its head. It is the one thing in a conversation that gets shorter by itself, so it
// does while its reader follows the bottom, where the answer stays as the rest goes; who scrolled up to read keeps all of
// it until they are back at the bottom, or leave.
import { useLayoutEffect, useRef, useState } from "react";
import type { ChatScroll } from "./chatScroll.ts";

/** `isDue`: it is over, and nothing keeps it open. Opened with the conversation, it is folded from the start. */
export function useFolded(isDue: boolean, scroll: ChatScroll): boolean {
  const [isFolded, setFolded] = useState(isDue);
  const due = useRef(isDue);
  useLayoutEffect(() => {
    due.current = isDue;
    if (!isDue || isFolded) return;
    const fold = () => scroll.following && setFolded(true);
    fold();
    return scroll.subscribe(fold);
  }, [isDue, isFolded, scroll]);
  // The conversation is left: hidden, it is kept as it is for a while (App.tsx, `Activity`).
  useLayoutEffect(() => () => setFolded(due.current), []);
  // It went on after all: what it does next comes under what it did.
  if (!isDue && isFolded) setFolded(false);
  return isDue && isFolded;
}
