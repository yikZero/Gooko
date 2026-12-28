// Whether a file dragged over the window came out of it (fileDrag.ts). Nothing says when the system's drag is over, and
// what is dragged does not say where it is from.

let dragged = false;

/** The chat does not offer to attach what was dragged out of it. */
export const ownFileDragged = (): boolean => dragged;

/** Remembers a drag of a file out of the window until the pointer is back without it, or the person turns to another app. */
export function rememberDrag(): void {
  if (dragged) return;
  dragged = true;
  const over = new AbortController();
  const forget = (event: Event) => {
    // The button is still held: not dropped yet.
    if (event.type === "pointermove" && (event as PointerEvent).buttons > 0) return;
    dragged = false;
    over.abort();
  };
  // Taking the next file from the Finder is a `blur`, and brings no pointer event before that file is over the window.
  for (const type of ["pointermove", "pointerdown", "blur"]) window.addEventListener(type, forget, { capture: true, signal: over.signal });
}
