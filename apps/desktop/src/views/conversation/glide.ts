// How the picture of the messages gets to where the list already is. The list itself is put there at once; the messages
// are drawn as far off as they were, and that distance goes to nothing. So there is never a list on its way that other
// code has to know about, and the picture moves on while the page is busy (the compositor plays it).

/** How fast it closes in, per second: a spring that starts and ends at rest and never swings past (iOS `ChatGlideSpring` too). */
const PULL = 18;
/** From further than one view away nothing in between can be read: what is on screen fades out, and the end fades in. */
const FADE_OUT_MS = 90;
const FADE_IN_MS = 180;
/** What is left to glide as it fades in. */
const FADE_RISE = 24;
const FRAME_MS = 1000 / 60;
/** Nothing is left to see of it from here. */
const DONE_PX = 0.25;
const MAX_MS = 1200;

/** A picture on its way, from its first moment (0 ms) on. */
export interface Glide {
  /** Where it was before: shown there, fading out, for `FADE_OUT_MS`. */
  readonly leaves?: number;
  /** How far off the messages are drawn as they move (below 0: above their place), and how fast that changes, px a second. */
  readonly off: number;
  readonly speed: number;
  /** How much of them shows as they move; it comes up to 1. */
  readonly shows: number;
}
export interface GlideMoment {
  readonly off: number;
  readonly speed: number;
  readonly shows: number;
}

export function glideAt(glide: Glide, ms: number): GlideMoment {
  if (glide.leaves !== undefined && ms < FADE_OUT_MS) return { off: glide.leaves, speed: 0, shows: 1 - Math.max(0, ms) / FADE_OUT_MS };
  const since = Math.max(0, ms - (glide.leaves === undefined ? 0 : FADE_OUT_MS));
  const t = since / 1000;
  const pull = glide.speed + PULL * glide.off;
  const left = Math.exp(-PULL * t);
  return {
    off: (glide.off + pull * t) * left,
    speed: (glide.speed - PULL * pull * t) * left,
    shows: Math.min(1, glide.shows + since / FADE_IN_MS),
  };
}

/**
 * The list went `by` px further, `ms` into `glide` (or with nothing on its way): the picture goes on from what shows.
 * `turns`: it was sent somewhere else, maybe back up. Else its end moved: an end come closer than what shows is where
 * the picture is then, not somewhere to come back from.
 */
export function glideOn(glide: Glide | undefined, ms: number, by: number, view: number, turns: boolean): Glide {
  if (glide?.leaves !== undefined && ms < FADE_OUT_MS) return { ...glide, leaves: glide.leaves + by };
  const now = glide ? glideAt(glide, ms) : { off: 0, speed: 0, shows: 1 };
  const off = now.off + by;
  if (!turns && off * now.off < 0) return { off: 0, speed: 0, shows: now.shows };
  // Never away from the end, nor so fast that it would go past it and come back.
  const fastest = -PULL * off;
  const speed = Math.min(Math.max(now.speed, Math.min(0, fastest)), Math.max(0, fastest));
  if (Math.abs(off) <= view) return { off, speed, shows: now.shows };
  return { leaves: off, off: Math.sign(off) * FADE_RISE, speed: 0, shows: 0 };
}

/** Whether the change of `glide` by `glideOn` leaves its clock running. */
export function keepsClock(glide: Glide | undefined, ms: number): boolean {
  return glide?.leaves !== undefined && ms < FADE_OUT_MS;
}

export function glideFrames(glide: Glide): { readonly keyframes: Keyframe[]; readonly duration: number } {
  const moments: { ms: number; at: GlideMoment }[] = [];
  const start = glide.leaves === undefined ? 0 : FADE_OUT_MS;
  if (start) moments.push({ ms: 0, at: glideAt(glide, 0) }, { ms: start, at: { off: glide.leaves!, speed: 0, shows: 0 } });
  for (let ms = start; ; ms += FRAME_MS) {
    const at = glideAt(glide, ms);
    const done = (Math.abs(at.off) <= DONE_PX && at.shows >= 1) || ms - start >= MAX_MS;
    moments.push({ ms, at: done ? { off: 0, speed: 0, shows: 1 } : at });
    if (done) break;
  }
  const duration = Math.max(FRAME_MS, moments.at(-1)!.ms);
  return {
    duration,
    keyframes: moments.map(({ ms, at }) => ({ offset: ms / duration, transform: `translateY(${at.off.toFixed(2)}px)`, opacity: at.shows })),
  };
}
