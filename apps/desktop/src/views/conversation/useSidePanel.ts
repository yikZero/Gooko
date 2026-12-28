// What stands beside the chat, one thing at a time: the conversation's history, or its details (an assistant's panel, a
// task's). The history lies over the details: closed by its own button, it gives them back.
import { startTransition, useCallback, useLayoutEffect, useRef, useState } from "react";
import type { HistorySearch } from "../history/historySearch.ts";

/** `detailsAt` says whether the details are open, given what the person chose on this page (nothing yet: undefined). */
export function useSidePanel(hasDetails: boolean, detailsAt: (choice: boolean | undefined) => boolean) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const [focusTick, setFocusTick] = useState(0);
  const [choice, setChoice] = useState<boolean>();
  /** What was looked for, for as long as the search is not over. */
  const search = useRef<HistorySearch>(undefined);
  const details = detailsAt(choice);
  const panel = historyOpen ? "history" : hasDetails && details ? "details" : undefined;
  const shown = useRef(panel === "details");
  useLayoutEffect(() => {
    shown.current = panel === "details";
  }, [panel]);

  /** Whether the details are to be seen now; read as a button is pressed, before a last press is drawn. */
  const detailsShown = useCallback(() => shown.current, []);
  const showDetails = useCallback((next: boolean) => {
    shown.current = next;
    // Going over to the details keeps what was looked for. Closing the panel ends the search with it.
    if (!next) search.current = undefined;
    startTransition(() => {
      setChoice(next);
      setHistoryOpen(false);
    });
  }, []);
  const openHistory = useCallback(() => {
    startTransition(() => {
      setHistoryOpen(true);
      setFocusTick((v) => v + 1);
    });
  }, []);
  const closeHistory = useCallback(() => {
    search.current = undefined;
    startTransition(() => setHistoryOpen(false));
  }, []);
  /** Folded away, whatever it shows, from a message picked in it that it lies over. Nobody closed it: the search goes on. */
  const makeRoom = useCallback(() => {
    shown.current = false;
    startTransition(() => {
      setChoice(false);
      setHistoryOpen(false);
    });
  }, []);

  return { panel, details, historyOpen, focusTick, search, detailsShown, showDetails, openHistory, closeHistory, makeRoom } as const;
}
