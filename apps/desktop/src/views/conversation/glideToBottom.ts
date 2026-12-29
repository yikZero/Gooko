// Scrolls a box to its bottom, or to a row a jump lands on, and keeps chasing the target while things move: a message the
// owner just sent lands, a reply starts, an older page arrives above. A native smooth scroll aims where the target was
// when it started.

/** How fast it closes in, per second: a spring that starts and ends at rest and never swings past (iOS `ChatGlideSpring` too). */
const PULL = 18;
/** A frame that took longer moves the box as one this long: after a commit that held the page up, it does not leap. */
const LONGEST_FRAME_MS = 34;
/** Give up gliding and land after this long, whatever is still arriving. */
const MAX_MS = 900;
/** From further than one view away nothing in between can be read: what is on screen fades out, and the end fades in. */
const FADE_OUT_MS = 90;
const FADE_IN_MS = 180;
/** What is left to glide as it fades in. */
const FADE_RISE = 24;

/** Where a glide is after a frame: how much is left, and how fast that changes (px a second, below 0 as it closes in). */
export function springStep(left: number, speed: number, ms: number): { readonly left: number; readonly speed: number } {
  const dt = Math.min(Math.max(ms, 0), LONGEST_FRAME_MS) / 1000;
  const pull = speed + PULL * left;
  const fade = Math.exp(-PULL * dt);
  const next = (left + pull * dt) * fade;
  // The end came closer while it moved: it stops there instead of going past and back.
  return next * left <= 0 ? { left: 0, speed: 0 } : { left: next, speed: (speed - PULL * pull * dt) * fade };
}

/** What is in the box now took the place of something else at once: it fades in. It moves nothing. */
export function fadeIn(el: HTMLElement): void {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FADE_IN_MS, easing: "ease-out" });
}

/** Moves the box to `target`, read again every frame, until it is there or the reader takes over (`interrupted`). The
 * only thing that scrolls it meanwhile. Returns a function that stops it quietly. */
function glide(el: HTMLElement, target: () => number | undefined, instant: boolean, ended: (interrupted: boolean) => void): () => void {
  let frame = 0;
  let fading: Animation | undefined;
  const stop = () => {
    cancelAnimationFrame(frame);
    if (fading) fading.onfinish = null;
    fading?.cancel();
    el.removeEventListener("wheel", interrupt);
    el.removeEventListener("pointerdown", interrupt);
    el.removeEventListener("touchstart", interrupt);
  };
  const interrupt = () => {
    stop();
    ended(true);
  };
  const land = () => {
    stop();
    const to = target();
    if (to !== undefined) el.scrollTop = to;
    ended(false);
  };
  if (instant || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    land();
    return stop;
  }
  el.addEventListener("wheel", interrupt, { passive: true });
  el.addEventListener("pointerdown", interrupt, { passive: true });
  el.addEventListener("touchstart", interrupt, { passive: true });
  let start = 0;
  let last = 0;
  let speed = 0;
  const step = (now: number) => {
    // From the first frame on, not from the call: what was sent is laid out in between, and that time is not the glide's.
    start ||= now;
    const to = target();
    const left = to === undefined ? 0 : to - el.scrollTop;
    if (to === undefined || Math.abs(left) <= 1 || now - start > MAX_MS) {
      land();
      return;
    }
    const next = springStep(left, speed, last ? now - last : 1000 / 60);
    last = now;
    speed = next.speed;
    const before = el.scrollTop;
    el.scrollTop += Math.sign(left) * Math.max(1, Math.abs(left - next.left));
    // Held at an end the target rounds past: as close as it gets.
    if (Math.abs(el.scrollTop - before) < 0.5) {
      land();
      return;
    }
    frame = requestAnimationFrame(step);
  };
  const first = target();
  if (first === undefined || Math.abs(first - el.scrollTop) <= el.clientHeight) {
    frame = requestAnimationFrame(step);
    return stop;
  }
  fading = el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: FADE_OUT_MS, easing: "ease-out", fill: "forwards" });
  fading.onfinish = () => {
    const to = target();
    if (to !== undefined) el.scrollTop = to - Math.sign(to - el.scrollTop) * FADE_RISE;
    fading?.cancel();
    fadeIn(el);
    fading = undefined;
    frame = requestAnimationFrame(step);
  };
  return stop;
}

/** Starts a glide; `ended` runs once it lands or wheel, pointer or touch input takes over. Returns a function that stops
 * it quietly. */
export function glideToBottom(el: HTMLElement, ended: () => void): () => void {
  return glide(el, () => el.scrollHeight - el.clientHeight, false, ended);
}

/** Room a jump leaves above a row for the conversation's header (the same 56px the turns keep as `scrollMarginTop`). */
export const JUMP_HEADER_ROOM = 56;

/** Where a jump puts a row's top in the view: centered when it fits below the header, else just under the header. */
export function jumpRowOffset(rowHeight: number, viewHeight: number, headerRoom = JUMP_HEADER_ROOM): number {
  return rowHeight <= viewHeight - 2 * headerRoom ? (viewHeight - rowHeight) / 2 : headerRoom;
}

/**
 * Scrolls a row of the box into place (`jumpRowOffset`) and aims again every frame: rows loading above it, images and
 * code settling around it move the target, and a native smooth scroll keeps its first target, measured to land a
 * whole page off when an older page arrived mid-way. `instant` lands now (a window just fetched around the row).
 * `ended` runs once it lands, or the reader takes over (`interrupted`). Returns a function that stops it quietly.
 */
export function glideToRow(el: HTMLElement, findRow: () => HTMLElement | null, instant: boolean, ended: (interrupted: boolean) => void): () => void {
  const target = (): number | undefined => {
    const row = findRow();
    if (!row) return undefined;
    const rect = row.getBoundingClientRect();
    const want = el.scrollTop + rect.top - el.getBoundingClientRect().top - jumpRowOffset(rect.height, el.clientHeight);
    return Math.min(Math.max(0, el.scrollHeight - el.clientHeight), Math.max(0, want));
  };
  return glide(el, target, instant, ended);
}
