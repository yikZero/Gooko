// What the screen really shows, frame by frame: the page's own frames stop while its thread is held up, and what the
// compositor moves meanwhile is seen only from outside. The runner films the window; stripes over the messages say, in
// black and white, how far down the messages each line of pixels is.

export interface FilmRequest {
  readonly x: number;
  /** The window's width in the page's pixels. */
  readonly width: number;
  readonly bits: number;
}
export interface Frame {
  /** Milliseconds, as `Date.now()`. */
  readonly at: number;
  /** The pixel of the messages at half the window's height. */
  readonly y: number;
}
declare global {
  interface Window {
    LAB_FILM?: readonly (readonly [at: number, y: number])[];
  }
}

const BITS = 16;

/** Films `act`. The messages must not be faded meanwhile. */
export async function filmed(
  content: HTMLElement,
  request: (film: "start" | FilmRequest) => Promise<void>,
  act: () => Promise<unknown>,
): Promise<readonly Frame[]> {
  const stripes = document.createElement("div");
  const image = Array.from({ length: BITS }, (_, bit) => {
    const half = 2 ** (BITS - 1 - bit);
    return `repeating-linear-gradient(to bottom, black 0 ${half}px, white ${half}px ${half * 2}px)`;
  });
  Object.assign(stripes.style, {
    position: "absolute",
    inset: "0 auto 0 0",
    width: `${BITS * 2}px`,
    zIndex: "9",
    backgroundImage: image.join(","),
    backgroundSize: "2px 100%",
    backgroundPosition: image.map((_, bit) => `${bit * 2}px 0`).join(","),
    backgroundRepeat: "no-repeat",
  });
  content.style.position = "relative";
  content.append(stripes);
  await request("start");
  await act();
  await request({ x: stripes.getBoundingClientRect().left, width: window.innerWidth, bits: BITS });
  stripes.remove();
  return (window.LAB_FILM ?? []).map(([at, y]) => ({ at, y }));
}
