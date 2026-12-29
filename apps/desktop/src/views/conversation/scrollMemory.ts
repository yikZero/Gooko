// Where the reader was in each conversation, kept by the row they were looking at and how far its top sat below the top
// of the view, not by a pixel offset: it survives another width, an older page loaded meanwhile, and the conversation
// being hidden behind another page. Element Web keeps its place the same way.
import { type RefObject, useLayoutEffect } from "react";
import type { ChatScroll } from "./chatScroll.ts";
import type { ReaderPlace } from "./readerPlace.ts";

export type ConversationScrollMemory =
  | { readonly pinned: true }
  | {
      readonly pinned: false;
      readonly anchorId: string;
      readonly offsetTop: number;
      /** The newest entry they saw before leaving the bottom: what came since is news. */
      readonly seen?: number;
    };

type Box = Pick<HTMLElement, "getBoundingClientRect" | "querySelector" | "querySelectorAll">;

/** Each row of the list carries its item's id. */
export const ROW_ID_ATTR = "data-row-id";

export function rowSelector(id: string): string {
  return `[${ROW_ID_ATTR}=${JSON.stringify(id)}]`;
}

/** The first row still showing below the top of the view, and how far its top sits from it (negative: above). */
export function captureViewportAnchor(box: Box): { anchorId: string; offsetTop: number } | undefined {
  const viewTop = box.getBoundingClientRect().top;
  for (const row of box.querySelectorAll(`[${ROW_ID_ATTR}]`)) {
    const rect = row.getBoundingClientRect();
    if (rect.bottom <= viewTop + 1) continue;
    const anchorId = row.getAttribute(ROW_ID_ATTR);
    return anchorId ? { anchorId, offsetTop: rect.top - viewTop } : undefined;
  }
  return undefined;
}

/** How far the remembered row is from where it sat; undefined when it is not in the list any more. */
export function viewportAnchorShift(box: Box, anchor: { readonly anchorId: string; readonly offsetTop: number }): number | undefined {
  const row = box.querySelector(rowSelector(anchor.anchorId));
  if (!row) return undefined;
  return row.getBoundingClientRect().top - box.getBoundingClientRect().top - anchor.offsetTop;
}

const MAX_SCROLL_MEMORY = 40;
const scrollMemory = new Map<string, ConversationScrollMemory>();

export function rememberScrollPosition(id: string, memory: ConversationScrollMemory): void {
  if (!id) return;
  scrollMemory.delete(id);
  scrollMemory.set(id, memory);
  if (scrollMemory.size > MAX_SCROLL_MEMORY) {
    const oldest = scrollMemory.keys().next().value;
    if (oldest !== undefined) scrollMemory.delete(oldest);
  }
}

export function getRememberedScrollPosition(id: string): ConversationScrollMemory | undefined {
  const hit = scrollMemory.get(id);
  if (!hit) return undefined;
  // Refresh LRU recency on read.
  scrollMemory.delete(id);
  scrollMemory.set(id, hit);
  return hit;
}

/** Where the reader is as the conversation opens. */
export function placeOnOpening(id: string): ReaderPlace {
  return (getRememberedScrollPosition(id)?.pinned ?? true) ? "following" : "reading";
}

const onScreen = new Map<string, () => void>();

/** The conversation is on screen: `down` takes it to its bottom. Returns how to say that it no longer is. */
export function offerLatest(id: string, down: () => void): () => void {
  onScreen.set(id, down);
  return () => {
    if (onScreen.get(id) === down) onScreen.delete(id);
  };
}

/** Whoever looks at the conversation next sees its latest: on screen it goes there now, any other opens there. */
export function showLatest(id: string): void {
  rememberScrollPosition(id, { pinned: true });
  onScreen.get(id)?.();
}

/** Forgets every remembered position (on unpair and in unit tests). */
export function clearScrollMemory(): void {
  scrollMemory.clear();
}

/**
 * Remembers the reader's place when the conversation goes away: switched from, unmounted, or hidden by `<Activity>`.
 * Render it before the rows: a layout cleanup runs while its later siblings are still in the document. It holds the
 * scroll element itself, not a ref, since the ref is cleared before this cleanup when `<Activity>` hides the page.
 */
export function RememberScrollPosition({
  conversationId,
  scrollEl,
  scroll,
  placed,
  seen,
}: {
  conversationId: string;
  scrollEl: HTMLElement | null;
  scroll: ChatScroll;
  /** Whether the position was placed yet: left before (a jump still on its way), the last one remembered stays. */
  placed: RefObject<boolean>;
  seen: RefObject<number>;
}): null {
  useLayoutEffect(() => {
    if (!scrollEl) return;
    return () => {
      if (scrollEl.clientHeight <= 0 || !placed.current) return;
      scroll.arrive();
      const anchor = scroll.following ? undefined : captureViewportAnchor(scrollEl);
      rememberScrollPosition(conversationId, anchor ? { pinned: false, ...anchor, seen: seen.current } : { pinned: true });
    };
  }, [conversationId, scrollEl, scroll, placed, seen]);
  return null;
}
