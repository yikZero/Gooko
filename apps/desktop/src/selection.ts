// Selecting text where most of the window can't be selected (styles/base.css): two things the browser does not do by
// itself there.
import { openModal } from "./components/focusTrap.ts";

/** As wide as a scroll bar gets that lies over the content. */
const SCROLL_BAR = 12;

/** The whole of the text that can be selected around `node`: a conversation, a preview, a path. */
function selectableAround(node: Node | null): Element | undefined {
  let el = node instanceof Element ? node : node?.parentElement;
  let found: Element | undefined;
  while (el && getComputedStyle(el).userSelect === "text") {
    found = el;
    el = el.parentElement;
  }
  return found;
}

/** Pressed where a scroll bar is: beside the content, or over its edge. */
function onScrollBar(event: MouseEvent, el: Element): boolean {
  const { overflowX, overflowY } = getComputedStyle(el);
  const scrolls = (overflow: string) => overflow === "auto" || overflow === "scroll";
  return (
    (scrolls(overflowY) && el.scrollHeight > el.clientHeight && event.offsetX > el.clientWidth - SCROLL_BAR) ||
    (scrolls(overflowX) && el.scrollWidth > el.clientWidth && event.offsetY > el.clientHeight - SCROLL_BAR)
  );
}

export function watchSelection(): void {
  // ⌘A outside a field takes all of the text last clicked in, and nothing where there is none. The browser would start
  // at the top of the window: every text on the page is painted, and ⌘C then copies nothing.
  document.addEventListener("selectstart", (event) => {
    // A drag or a double click starts at the words under the pointer, ⌘A in a field at the field.
    if (event.target !== document.body) return;
    event.preventDefault();
    const selection = document.getSelection();
    const anchor = selection?.anchorNode ?? null;
    const modal = openModal();
    // What was clicked before a dialog opened is behind it.
    const around = modal && !modal.contains(anchor) ? undefined : selectableAround(anchor);
    if (around) selection?.selectAllChildren(around);
  });
  // A click beside the text drops the selection, as anywhere; one on a button or in a menu may be about it, and one on a
  // scroll bar is not about the text.
  document.addEventListener("mousedown", (event) => {
    if (event.button !== 0 || event.defaultPrevented || !(event.target instanceof Element)) return;
    if (event.target.closest('button, [role^="menuitem"]') || getComputedStyle(event.target).userSelect === "text" || onScrollBar(event, event.target)) return;
    document.getSelection()?.removeAllRanges();
  });
}
