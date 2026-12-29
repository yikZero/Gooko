// How the picture of the messages gets to where the list already is. The list itself is put there at once; the messages
// are drawn as far off as they were, and that distance goes to nothing. So there is never a list on its way that other
// code has to know about, and the picture moves on while the page is busy (the compositor plays it).

/** How fast it closes in, per second: a spring that starts and ends at rest and never swings past (iOS `ChatGlideSpring` too). */
const PULL = 18;
const FRAME_MS = 1000 / 60;
/** Nothing is left to see of it from here. */
const DONE_PX = 0.25;
const MAX_MS = 1200;

/** A picture on its way: how far off the messages are drawn (below 0: above their place), and how fast that changes, px a second. */
export interface Glide {
  readonly off: number;
  readonly speed: number;
}
const THERE: Glide = { off: 0, speed: 0 };

export function glideAt(glide: Glide, ms: number): Glide {
  const t = Math.max(0, ms) / 1000;
  const pull = glide.speed + PULL * glide.off;
  const left = Math.exp(-PULL * t);
  return { off: (glide.off + pull * t) * left, speed: (glide.speed - PULL * pull * t) * left };
}

/**
 * The list went `by` px further, `ms` into `glide` (or with nothing on its way): the picture goes on from what shows.
 * `turns`: it was sent somewhere else, maybe back up. Else its end moved: an end come closer than what shows is where
 * the picture is then, not somewhere to come back from. From further than one view away nothing in between can be read:
 * it is there at once.
 */
export function glideOn(glide: Glide | undefined, ms: number, by: number, view: number, turns: boolean): Glide {
  const now = glide ? glideAt(glide, ms) : THERE;
  const off = now.off + by;
  if (Math.abs(off) > view || (!turns && off * now.off < 0)) return THERE;
  // Never away from the end, nor so fast that it would go past it and come back.
  const fastest = -PULL * off;
  return { off, speed: Math.min(Math.max(now.speed, Math.min(0, fastest)), Math.max(0, fastest)) };
}

export function glideFrames(glide: Glide): { readonly keyframes: Keyframe[]; readonly duration: number } {
  const offs: number[] = [];
  for (let ms = 0; ; ms += FRAME_MS) {
    const { off } = glideAt(glide, ms);
    const done = Math.abs(off) <= DONE_PX || ms >= MAX_MS;
    offs.push(done ? 0 : off);
    if (done) break;
  }
  // Two at least: one alone would be where it goes, from where it belongs.
  if (offs.length === 1) offs.push(0);
  return { duration: (offs.length - 1) * FRAME_MS, keyframes: offs.map((off) => ({ transform: `translateY(${off.toFixed(2)}px)` })) };
}
