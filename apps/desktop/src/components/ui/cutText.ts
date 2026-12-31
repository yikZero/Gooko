// Whether a text shows whole or ends in the "…" of its styles (`text-overflow: ellipsis`, or a line clamp).

/** Whether the "…" of its styles cuts this element's own text. */
export function isCut(el: Element): boolean {
  const style = getComputedStyle(el);
  if (style.webkitLineClamp !== "none") return el.scrollHeight > el.clientHeight;
  if (style.textOverflow !== "ellipsis" || style.overflowX === "visible") return false;
  // A field with the caret in it shows no "…": its text moves along.
  if (el instanceof HTMLInputElement) return el.type !== "password" && el.scrollWidth > el.clientWidth && el !== document.activeElement;
  // Not `scrollWidth`: it is a whole number, and a text half a pixel too wide already loses its last letters.
  const text = document.createRange();
  text.selectNodeContents(el);
  const room = el.getBoundingClientRect().width - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
  return text.getBoundingClientRect().width > room + 0.02;
}

/** The cut text an element is or stands in. One drawn in parts (`data-full-text`) is one text: cut when any of them is. */
export function cutAround(from: Element): HTMLElement | undefined {
  for (let el: Element | null = from; el && el !== document.body; el = el.parentElement) {
    if (!(el instanceof HTMLElement)) continue;
    if (isCut(el)) return el.closest<HTMLElement>("[data-full-text]") ?? el;
    if (el.dataset.fullText !== undefined && [...el.children].some(isCut)) return el;
  }
  return undefined;
}

/** What a cut text says in full: what something around it says for it (`data-full-text`, a path in two parts), else its own words. */
export const fullText = (cut: HTMLElement): string =>
  cut instanceof HTMLInputElement ? cut.value : cut.closest<HTMLElement>("[data-full-text]")?.dataset.fullText || cut.textContent.trim();

/** What the first cut text of an element says in full; undefined when all of it shows. */
export function cutTextIn(el: Element): string | undefined {
  const cut = [el, ...el.querySelectorAll("*")].find((part): part is HTMLElement => part instanceof HTMLElement && isCut(part));
  return cut && fullText(cut);
}
