// Draws an avatar in Gooko's look: one plain creature close to the camera on a dark square, its head tilted, with big
// shiny eyes. A design says only what differs (outline, color, a part or two); light, shade, eyes and background are the
// same for all, so whatever an assistant draws belongs to the family. Made here as a PNG, so the apps show it like any
// other picture and need nothing of their own.
import { deflateSync } from "node:zlib";
import { AVATAR_MAX_PX } from "../files/types.ts";
import { oklchHex, oklchOf } from "../shared/assistant-color.ts";

/** A shape beside the body (an ear, a leaf, a cap), in the same coordinates. */
export interface AvatarPart {
  /** SVG path data in a 1024 square: M, L, C, Q, Z with absolute coordinates. */
  readonly path: string;
  /** The body's color when left out. */
  readonly color?: string;
  /** `behind` the body (an ear, the default), `inside` its outline (a face patch) or `over` it (a cap, a beak); always under the eyes. */
  readonly place?: "behind" | "inside" | "over";
}

export interface AvatarDesign {
  /** The body's outline, open towards the bottom edge (src/avatar/family.ts has the family's). */
  readonly body: string;
  readonly color: string;
  readonly parts?: readonly AvatarPart[];
  readonly eyes?: "two" | "one" | "sleepy";
  readonly mouth?: "smile" | "nose" | "none";
  /** Degrees; Gooko's is 20. */
  readonly tilt?: number;
  /** How far the face sits from its usual place, for a body that is taller or lower. */
  readonly faceY?: number;
}

type Point = readonly [number, number];
type Rgb = readonly [number, number, number];
type Mask = Float32Array;

const VIEW = 1024;
const rgbOf = (hex: string): Rgb => {
  const byte = (at: number) => Number.parseInt(hex.slice(at, at + 2), 16);
  return [byte(1), byte(3), byte(5)];
};
/** The dark behind every one of them, Gooko's own. */
const NIGHT = [rgbOf("#060C16"), rgbOf("#101E31")] as const;
const IRIS = rgbOf("#1C4468");
const EYE = { dx: 162, y: 416, rx: 135, ry: 151 };

const clamp = (v: number, low = 0, high = 1) => Math.min(high, Math.max(low, v));

/**
 * The tones a color is shaded with, as light does it: warmer and lighter at the upper left, deeper and stronger at the
 * lower right. White or black mixed in instead makes it chalky and gray.
 */
function tones(hex: string): { readonly light: Rgb; readonly base: Rgb; readonly deep: Rgb; readonly shade: Rgb } {
  const { l, c, h } = oklchOf(...rgbOf(hex));
  // Towards yellow (100°) in the light, away from it in the shade.
  const toYellow = ((100 - h + 540) % 360) - 180;
  const turn = (by: number) => (h + Math.sign(toYellow || -1) * Math.min(by, by > 0 ? Math.abs(toYellow) : by) + 360) % 360;
  const away = Math.abs(toYellow) < 25 ? h + (h >= 100 ? 14 : -14) * Math.min(1, c / 0.12) : turn(-10);
  return {
    light: rgbOf(oklchHex(l + (1 - l) * 0.38, c * 0.92, turn(8))),
    base: rgbOf(oklchHex(l, c, h)),
    deep: rgbOf(oklchHex(l * 0.87, c * 1.3, away)),
    shade: rgbOf(oklchHex(l * 0.6, c * 1.1, away)),
  };
}

const PATH = /[MLCQZ]|-?\d+(?:\.\d+)?/g;

/** The outline's points, curves cut into short lines. Throws on what is not a path. */
function flatten(d: string, move: (x: number, y: number) => Point): Point[][] {
  if (!/^[MLCQZ\d\s.,-]+$/.test(d)) throw new Error("A path has only M, L, C, Q and Z with absolute numbers");
  const tokens = d.match(PATH) ?? [];
  const loops: Point[][] = [];
  let at = 0;
  let command = "";
  let here: Point = [0, 0];
  const point = (): Point => {
    const x = Number(tokens[at++]);
    const y = Number(tokens[at++]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 4 * VIEW || Math.abs(y) > 4 * VIEW)
      throw new Error("A path's numbers are cut off or too large");
    return [x, y];
  };
  while (at < tokens.length) {
    if (/[MLCQZ]/.test(tokens[at]!)) command = tokens[at++]!;
    else if (command === "" || command === "Z") throw new Error("A path starts with M");
    if (command === "Z") continue;
    if (command === "M") {
      here = point();
      loops.push([move(...here)]);
      command = "L";
      continue;
    }
    const line = loops.at(-1);
    if (!line) throw new Error("A path starts with M");
    const through = command === "L" ? [point()] : command === "Q" ? [point(), point()] : [point(), point(), point()];
    const all = [here, ...through];
    const steps = command === "L" ? 1 : 24;
    for (let i = 1; i <= steps; i++) {
      // De Casteljau, for any number of control points.
      let row = all;
      while (row.length > 1)
        row = row.slice(1).map((p, k) => [row[k]![0] + ((p[0] - row[k]![0]) * i) / steps, row[k]![1] + ((p[1] - row[k]![1]) * i) / steps] as const);
      line.push(move(...row[0]!));
    }
    here = through.at(-1)!;
  }
  return loops;
}

const LINES = 4;

/** How much of each pixel the outline covers (nonzero winding, `LINES` lines a pixel, exact along each). */
function fill(loops: readonly (readonly Point[])[], n: number): Mask {
  const mask = new Float32Array(n * n);
  for (let line = 0; line < n * LINES; line++) {
    const y = (line + 0.5) / LINES;
    const crossings: (readonly [x: number, turn: number])[] = [];
    for (const loop of loops) {
      for (let i = 0; i < loop.length; i++) {
        const a = loop[i]!;
        const b = loop[(i + 1) % loop.length]!;
        if (a[1] <= y !== b[1] <= y) crossings.push([a[0] + ((y - a[1]) * (b[0] - a[0])) / (b[1] - a[1]), a[1] < b[1] ? 1 : -1]);
      }
    }
    crossings.sort((p, q) => p[0] - q[0]);
    const row = Math.floor(line / LINES) * n;
    let winding = 0;
    for (let i = 0; i + 1 < crossings.length; i++) {
      winding += crossings[i]![1];
      if (!winding) continue;
      const from = clamp(crossings[i]![0], 0, n);
      const to = clamp(crossings[i + 1]![0], 0, n);
      for (let x = Math.floor(from); x < to; x++) mask[row + x]! += (Math.min(to, x + 1) - Math.max(from, x)) / LINES;
    }
  }
  return mask;
}

/** Three box blurs, close to a Gaussian of `sigma` pixels; outside the picture counts as its edge. */
function blur(mask: Mask, n: number, sigma: number): Mask {
  const r = Math.max(1, Math.round((Math.sqrt(4 * sigma * sigma + 1) - 1) / 2));
  let from = mask;
  for (let pass = 0; pass < 6; pass++) {
    const to = new Float32Array(n * n);
    const [along, across] = pass % 2 ? [n, 1] : [1, n];
    for (let k = 0; k < n; k++) {
      const start = k * across;
      const read = (i: number) => from[start + clamp(i, 0, n - 1) * along]!;
      let sum = 0;
      for (let i = -r; i <= r; i++) sum += read(i);
      for (let i = 0; i < n; i++) {
        to[start + i * along] = sum / (2 * r + 1);
        sum += read(i + r + 1) - read(i - r);
      }
    }
    from = to;
  }
  return from;
}

/** The avatar's pixels, `n` a side. */
export function avatarPixels(design: AvatarDesign, n: number = AVATAR_MAX_PX): Uint8Array {
  const px = n / VIEW;
  const angle = ((design.tilt ?? 14) * Math.PI) / 180;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  // The head is turned about its middle and close enough that its shoulder leaves the picture.
  const SIZE = 1.1;
  const at = { x: 512 - angle * 200, y: 652 };
  const move = (x: number, y: number): Point => {
    const [u, v] = [(x - 512) * SIZE, (y - 520) * SIZE];
    return [(at.x + u * cos - v * sin) * px, (at.y + u * sin + v * cos) * px];
  };
  /** Back into the design's own coordinates. */
  const own = (x: number, y: number): Point => {
    const [u, v] = [x / px - at.x, y / px - at.y];
    return [512 + (u * cos + v * sin) / SIZE, 520 + (v * cos - u * sin) / SIZE];
  };

  const image = new Float32Array(n * n * 3);
  const each = (paint: (i: number, x: number, y: number) => void) => {
    for (let y = 0, i = 0; y < n; y++) for (let x = 0; x < n; x++, i++) paint(i, x + 0.5, y + 0.5);
  };
  const put = (i: number, color: Rgb, alpha: number) => {
    if (alpha <= 0) return;
    for (let k = 0; k < 3; k++) image[i * 3 + k]! += (color[k]! - image[i * 3 + k]!) * alpha;
  };
  const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  each((i, _x, y) => put(i, mix(NIGHT[0], NIGHT[1], y / n), 1));

  /** One shape of a single color, rounded by light: brighter to the upper left, a soft dark edge, a thin lit rim. */
  const solid = (mask: Mask, color: string) => {
    const { light, base, deep, shade } = tones(color);
    const soft = blur(mask, n, 42 * px);
    const thin = blur(mask, n, 5 * px);
    each((i, x, y) => {
      const alpha = mask[i]!;
      if (!alpha) return;
      const [u, v] = own(x, y);
      const t = clamp(((u - 230) * 570 + (v - 190) * 810) / (570 * 570 + 810 * 810));
      let tone = t < 0.42 ? mix(light, base, t / 0.42) : mix(base, deep, (t - 0.42) / 0.58);
      tone = mix(tone, shade, clamp(1 - soft[i]!) * 0.24);
      tone = mix(tone, light, clamp((1 - thin[i]!) * 1.6) * 0.55 * (1 - t));
      put(i, tone, alpha);
    });
  };
  const shadow = (of: Mask, on: Mask | undefined, color: string, strength: number) => {
    const { shade } = tones(color);
    const soft = blur(of, n, 16 * px);
    const down = Math.round(12 * px) * n;
    each((i) => put(i, shade, (soft[Math.max(0, i - down)] ?? 0) * strength * (on ? on[i]! : 1)));
  };

  const parts = (design.parts ?? []).map((part) => ({ place: "behind", ...part, color: part.color ?? design.color, mask: fill(flatten(part.path, move), n) }));
  const body = fill(flatten(design.body, move), n);
  const behind = parts.filter((p) => p.place === "behind");
  for (const part of behind) solid(part.mask, part.color);
  for (const part of behind) shadow(body, part.mask, part.color, 0.4);
  solid(body, design.color);
  for (const part of parts.filter((p) => p.place !== "behind")) {
    if (part.place === "inside") for (let i = 0; i < part.mask.length; i++) part.mask[i]! *= body[i]!;
    // A patch is a color of the body, not a thing on it.
    else shadow(part.mask, body, design.color, 0.4);
    solid(part.mask, part.color);
  }

  const faceY = design.faceY ?? 0;
  const skin = tones(design.color);
  const oval = (cx: number, cy: number, rx: number, ry: number) => {
    const ring = Array.from({ length: 96 }, (_, k) => move(cx + rx * Math.cos((k * Math.PI) / 48), cy + ry * Math.sin((k * Math.PI) / 48)));
    return fill([ring], n);
  };
  const flat = (mask: Mask, color: Rgb, strength = 1) => each((i) => put(i, color, mask[i]! * strength));
  const one = design.eyes === "one";
  const big = one ? 1.42 : 1;
  for (const cx of one ? [512] : [512 - EYE.dx, 512 + EYE.dx]) {
    const cy = EYE.y + faceY + (one ? 26 : 0);
    const [rx, ry] = [EYE.rx * big, EYE.ry * big];
    const eye = oval(cx, cy, rx, ry);
    shadow(eye, undefined, design.color, 0.55);
    each((i, x, y) => {
      if (!eye[i]) return;
      const [u, v] = own(x, y);
      const down = clamp((v - cy + ry) / (2 * ry));
      const glow = clamp(1 - Math.hypot((u - cx + 20) / (rx * 1.25), (v - cy - ry) / (ry * 1.25)));
      const iris = mix([4, 8, 14], NIGHT[1], clamp(down * 1.6 - 0.7));
      put(i, mix(iris, IRIS, glow * 0.8), eye[i]!);
    });
    if (design.eyes === "sleepy") {
      const line = cy - ry * 0.42;
      const lid = fill(
        flatten(`M${cx - 200} ${cy - 220} L${cx + 200} ${cy - 220} L${cx + 200} ${line + 26} Q${cx} ${line - 36} ${cx - 200} ${line + 26} Z`, move),
        n,
      );
      const { light, base, shade } = skin;
      const low = blur(lid, n, 5 * px);
      each((i) => {
        if (!eye[i]) return;
        put(i, shade, clamp(low[i]! * 2) * eye[i]! * 0.6 * (1 - lid[i]!));
        put(i, mix(light, base, 0.45), lid[i]! * eye[i]!);
      });
      flat(oval(cx + 42, cy - 2, 33, 36), [255, 255, 255]);
    } else {
      flat(oval(cx + 44 * big, cy - 66 * big, 40 * big, 44 * big), [255, 255, 255]);
    }
    flat(oval(cx - 48 * big, cy + 76 * big, 15 * big, 15 * big), [255, 255, 255], 0.8);
  }

  const y = faceY + (one ? 700 : 640);
  const ink = mix(NIGHT[0], NIGHT[1], 0.4);
  if ((design.mouth ?? "smile") === "nose") for (const cx of [472, 552]) flat(oval(cx, y, 15, 18), ink);
  if ((design.mouth ?? "smile") === "smile") {
    // A line of even width with round ends: the outline of its two edges, and a dot at each end.
    const curve = (t: number): Point => [462 * (1 - t) ** 2 + 2 * 512 * t * (1 - t) + 562 * t * t, y * (1 - t) ** 2 + 2 * (y + 46) * t * (1 - t) + y * t * t];
    const edge = (side: number) =>
      Array.from({ length: 25 }, (_, k) => {
        const t = k / 24;
        const [dx, dy] = [100, 2 * 46 * (1 - 2 * t)];
        const long = Math.hypot(dx, dy);
        const [cx, cy] = curve(t);
        return move(cx - (dy / long) * 10 * side, cy + (dx / long) * 10 * side);
      });
    const mouth = fill([[...edge(1), ...edge(-1).reverse()]], n);
    for (const end of [oval(462, y, 10, 10), oval(562, y, 10, 10)]) for (let i = 0; i < mouth.length; i++) mouth[i] = Math.max(mouth[i]!, end[i]!);
    flat(mouth, ink);
  }

  const rgba = new Uint8Array(n * n * 4);
  for (let i = 0; i < n * n; i++) {
    for (let k = 0; k < 3; k++) rgba[i * 4 + k] = Math.round(clamp(image[i * 3 + k]!, 0, 255));
    rgba[i * 4 + 3] = 255;
  }
  return rgba;
}

/** Opaque pixels as a PNG. */
export function encodePng(rgba: Uint8Array, n: number): Buffer {
  const table = Array.from({ length: 256 }, (_, k) => {
    let c = k;
    for (let bit = 0; bit < 8; bit++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const chunk = (type: string, data: Buffer) => {
    const out = Buffer.alloc(data.length + 12);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, "latin1");
    data.copy(out, 8);
    let crc = 0xffffffff;
    for (const byte of out.subarray(4, data.length + 8)) crc = table[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
    out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, data.length + 8);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(n, 0);
  head.writeUInt32BE(n, 4);
  // 8 bits a channel, RGB. Each row is written as its difference from the one above, which soft shades pack well as.
  head.set([8, 2], 8);
  const rows = Buffer.alloc(n * (n * 3 + 1));
  for (let y = 0; y < n; y++) {
    const start = y * (n * 3 + 1);
    rows[start] = 2;
    for (let x = 0; x < n; x++) {
      for (let k = 0; k < 3; k++) {
        const i = (y * n + x) * 4 + k;
        rows[start + 1 + x * 3 + k] = rgba[i]! - (y ? rgba[i - n * 4]! : 0);
      }
    }
  }
  return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

export const drawAvatar = (design: AvatarDesign, n: number = AVATAR_MAX_PX): Buffer => encodePng(avatarPixels(design, n), n);
