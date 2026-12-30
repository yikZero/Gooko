/** A place for a floating layer: what it stands at, and the element that scrolls and hides it. */
export type Line = { readonly contextElement: Element; getBoundingClientRect(): DOMRect };

/**
 * The line of a link that the pointer is on, or its first for the keyboard; nothing if it has only one. The one box around a
 * text that runs on over lines is as wide as the paragraph, and its middle is often over neither part.
 */
export function lineAt(el: Element, pointerY: number | undefined): Line | undefined {
  const lines = [...el.getClientRects()];
  if (lines.length < 2) return undefined;
  const distance = ({ top, bottom }: DOMRect) => (pointerY === undefined ? 0 : Math.max(top - pointerY, pointerY - bottom, 0));
  const at = lines.reduce((nearest, line, i) => (distance(line) < distance(lines[nearest]!) ? i : nearest), 0);
  // Asked again on every scroll and resize; the text may then stand on fewer lines.
  return { contextElement: el, getBoundingClientRect: () => el.getClientRects()[at] ?? el.getBoundingClientRect() };
}
