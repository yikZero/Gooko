// First-run setup places its column and its pictures by a share of the room left over (4 parts above, 5 below), which
// seldom ends on a whole pixel: every line, icon and edge inside would be drawn between two, each rounded its own way.

/** A `ref` for an element with `position: relative`: moves it by the fraction that is missing, at every size. */
export function onWholePixels(el: HTMLElement | null) {
  const room = el?.parentElement;
  if (!el || !room) return;
  let moved = { x: 0, y: 0 };
  const place = () => {
    // Where layout puts it, without its entrance and without the last correction.
    const box = el.getBoundingClientRect();
    const entrance = new DOMMatrix(getComputedStyle(el).transform);
    const x = box.left - entrance.e - moved.x;
    const y = box.top - entrance.f - moved.y;
    moved = { x: Math.round(x) - x, y: Math.round(y) - y };
    el.style.left = `${moved.x / el.currentCSSZoom}px`;
    el.style.top = `${moved.y / el.currentCSSZoom}px`;
  };
  const sizes = new ResizeObserver(place);
  sizes.observe(room);
  sizes.observe(el);
  return () => sizes.disconnect();
}
