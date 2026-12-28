// The icons of the iPhone app, as custom symbols: they take the size, weight and color of the text they stand beside,
// as SF Symbols do. Which ones there are is `AppIcon` (apps/ios/Gooko/App/AppIcon.swift); a drawing comes from
// apps/ios/icons.svg, and what is not there from the desktop's icons/central.tsx, so that both apps draw it alike.
//   pnpm icons:gen    writes apps/ios/Gooko/Resources/Icons.xcassets after a change in any of the three
// `scripts/guard.mjs` fails when the symbols are out of date.
//
// A symbol holds outlines, not lines, for three weights. The system works out the others and the scales from them, for
// which they must have the same points in the same order. So a line's outline is made here: its points move in
// proportion to its width, and any weight in between is exact.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const CASES = "apps/ios/Gooko/App/AppIcon.swift";
const DRAWN = "apps/ios/icons.svg";
const DESKTOP = "apps/desktop/src/icons/central.tsx";
const CATALOG = "apps/ios/Gooko/Resources/Icons.xcassets";
export const isIconFile = (path) => [CASES, DRAWN, DESKTOP, "scripts/ios-icons.mjs"].includes(path) || path.startsWith(`${CATALOG}/`);

/**
 * The line at each weight, in the 24 units an icon is drawn in. Regular is as thick as Apple's symbols beside the same text
 * (1.5 pt at 17 pt); the set's own 1.5 looks thin among them. Black is where Medium comes out near 2 and Semibold near 2.25.
 */
const WEIGHTS = { Ultralight: 0.75, Regular: 1.75, Black: 3.25 };
/** At 100 pt the 24 units are 120 pt high, so a circle is as large as Apple's; the small scale is 0.783 of that. */
const UNIT = (120 / 24) * 0.783;
/** Apple's template at 100 pt: the middle of an icon is the middle of a capital letter. */
const CAP_HEIGHT = 70.459;
const BASELINE = { S: 146, M: 346, L: 546 };
const CENTER_X = { Ultralight: 265, Regular: 465, Black: 665 };
/** Room left and right of the ink, as the circle has in its 24 units. */
const SIDE = 2;

/** Whose parts, in the order they are drawn, light up one after the other while it is in use (`.symbolEffect(.variableColor)`). */
const LAYERED = new Set(["voiceHigh"]);
/** The layer a part is in, for each way a symbol is colored. */
const layers = (i) => [`monochrome-${i}`, `multicolor-${i}:tintColor`, `hierarchical-${i}:primary`];

const add = (a, b, by = 1) => [a[0] + b[0] * by, a[1] + b[1] * by];
const minus = (a, b) => [a[0] - b[0], a[1] - b[1]];
const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const size = (a) => Math.hypot(a[0], a[1]);
const unit = (a) => [a[0] / size(a), a[1] / size(a)];
const normal = (a) => [a[1], -a[0]];
const same = (a, b) => size(minus(a, b)) < 1e-6;

// Reading: every shape becomes contours of lines (2 points) and cubic curves (4 points).

function arc(from, rx, ry, large, sweep, to) {
  // SVG 1.1 F.6.5, for ellipses that are not turned.
  const [x, y] = [(from[0] - to[0]) / 2 / rx, (from[1] - to[1]) / 2 / ry];
  const far = Math.sqrt(Math.max(0, 1 / (x * x + y * y) - 1)) * (large === sweep ? -1 : 1);
  const center = [far * y, -far * x];
  const start = Math.atan2(y - center[1], x - center[0]);
  let turn = Math.atan2(-y - center[1], -x - center[0]) - start;
  if (sweep && turn < 0) turn += 2 * Math.PI;
  if (!sweep && turn > 0) turn -= 2 * Math.PI;
  const middle = [(from[0] + to[0]) / 2 + center[0] * rx, (from[1] + to[1]) / 2 + center[1] * ry];
  const count = Math.ceil(Math.abs(turn) / (Math.PI / 2) - 1e-6);
  const step = turn / count;
  const pull = (4 / 3) * Math.tan(step / 4);
  const on = (angle, along = 0) => [middle[0] + rx * (Math.cos(angle) - along * Math.sin(angle)), middle[1] + ry * (Math.sin(angle) + along * Math.cos(angle))];
  return Array.from({ length: count }, (_, i) => {
    const angle = start + i * step;
    return [on(angle), on(angle, pull), on(angle + step, -pull), on(angle + step)];
  });
}

function readPath(d) {
  const contours = [];
  let contour;
  let at = [0, 0];
  const go = (points) => {
    if (!contour) {
      contour = { segments: [], closed: false, start: at };
      contours.push(contour);
    }
    contour.segments.push([at, ...points]);
    at = points.at(-1);
  };
  for (const [, command, rest] of d.matchAll(/([A-Za-z])([^A-Za-z]*)/g)) {
    const n = (rest.match(/-?(?:\d+\.?\d*|\.\d+)/g) ?? []).map(Number);
    const takes = { M: 2, L: 2, H: 1, V: 1, C: 6, A: 7, Z: 0 }[command];
    if (n.length !== takes) throw new Error(`cannot read "${command}${rest}" in a path`);
    if (command === "Z") {
      if (!same(at, contour.start)) go([contour.start]);
      contour.closed = true;
      at = contour.start;
      contour = undefined;
    } else if (command === "M") {
      contour = undefined;
      at = n;
    } else if (command === "A") for (const curve of arc(at, n[0], n[1], n[3] === 1, n[4] === 1, n.slice(5))) go(curve.slice(1));
    else if (command === "C") go([n.slice(0, 2), n.slice(2, 4), n.slice(4)]);
    else if (command === "H") go([[n[0], at[1]]]);
    else if (command === "V") go([[at[0], n[0]]]);
    else go([n]);
  }
  return contours;
}

function readShape(tag, attributes) {
  const n = (name) => Number(attributes[name]);
  if (tag === "path") return readPath(attributes.d);
  if (tag === "circle" || tag === "ellipse") {
    const [rx, ry] = tag === "circle" ? [n("r"), n("r")] : [n("rx"), n("ry")];
    const [left, right] = [n("cx") - rx, n("cx") + rx];
    return readPath(`M${left} ${n("cy")}A${rx} ${ry} 0 0 1 ${right} ${n("cy")}A${rx} ${ry} 0 0 1 ${left} ${n("cy")}Z`);
  }
  throw new Error(`cannot read a <${tag}>`);
}

// Outlines. The points of a curve move along their normals, its handles by how much longer the curve gets there.

function split([a, b, c, d], t) {
  const mix = (p, q) => add(p, minus(q, p), t);
  const [ab, bc, cd] = [mix(a, b), mix(b, c), mix(c, d)];
  const [abc, bcd] = [mix(ab, bc), mix(bc, cd)];
  const middle = mix(abc, bcd);
  return [
    [a, ab, abc, middle],
    [middle, bcd, cd, d],
  ];
}

const pointAt = (curve, t) => split(curve, t)[0][3];

/** The start of a curve: which way it goes, and how strongly it bends. */
function startOf([a, b, c, d]) {
  const first = [b, c, d].find((p) => !same(p, a));
  const along = minus(b, a);
  return { way: unit(minus(first, a)), bend: same(a, b) ? 0 : ((2 / 3) * cross(along, minus(c, b))) / size(along) ** 3 };
}

function offset(segment, by) {
  if (segment.length === 2) {
    const side = normal(unit(minus(segment[1], segment[0])));
    return segment.map((p) => add(p, side, by));
  }
  const start = startOf(segment);
  const back = startOf([...segment].reverse());
  const [a, d] = [add(segment[0], normal(start.way), by), add(segment[3], normal(back.way), -by)];
  // Seen from its end a curve bends the other way, and its other side is meant: the two cancel out.
  return [a, add(a, minus(segment[1], segment[0]), 1 + by * start.bend), add(d, minus(segment[2], segment[3]), 1 - by * back.bend), d];
}

/** As many pieces as it takes for the outline of a wide line to be right within a hundredth of a unit. */
function pieces(segment) {
  if (segment.length === 2) return [segment];
  const by = WEIGHTS.Black / 2;
  const halves = split(segment, 0.5);
  const [middle] = halves[1];
  const across = normal(startOf(halves[1]).way);
  const isRight = [by, -by].every((side) => {
    const outline = offset(segment, side);
    const goal = add(middle, across, side);
    return Array.from({ length: 41 }, (_, i) => pointAt(outline, 0.4 + i / 200)).some((p) => size(minus(p, goal)) < 0.01);
  });
  if (isRight || size(minus(segment[3], segment[0])) < 0.2) return [segment];
  return halves.flatMap(pieces);
}

/** A round corner or end: from one side of the line to the other, about `center`. */
function roundTo(center, from, to, by) {
  const angle = Math.atan2(cross(from, to), dot(from, to));
  // Half a turn goes round the front, wherever rounding puts the sign.
  const turn = Math.abs(Math.abs(angle) - Math.PI) < 1e-6 ? Math.PI : angle;
  const count = Math.ceil(Math.abs(turn) / (Math.PI / 2) - 1e-6);
  const pull = (4 / 3) * Math.tan(turn / count / 4);
  const at = (a) => [from[0] * Math.cos(a) - from[1] * Math.sin(a), from[0] * Math.sin(a) + from[1] * Math.cos(a)];
  return Array.from({ length: count }, (_, i) => {
    const [a, b] = [at((turn * i) / count), at((turn * (i + 1)) / count)];
    const quarter = [a, add(a, [-a[1], a[0]], pull), add(b, [-b[1], b[0]], -pull), b];
    return quarter.map((p) => add(center, p, by));
  });
}

const wayIn = (segment) => (segment.length === 2 ? unit(minus(segment[1], segment[0])) : startOf(segment).way);
const wayOut = (segment) => wayIn([...segment].reverse()).map((v) => -v);

/** One side of a line, all along it; the segments between its own are what joins them. */
function side(segments, by, closed, join) {
  // At a tip that turns right back, only the way round the whole contour says which side is outside.
  const isInside = closed && area({ segments }) < 0;
  const out = [];
  let isSmooth = false;
  segments.forEach((segment, i) => {
    const moved = offset(segment, by);
    if (isSmooth) moved[0] = out.at(-1).at(-1);
    out.push(moved);
    const next = segments[i + 1] ?? (closed ? segments[0] : undefined);
    if (!next) return;
    const [way, then] = [wayOut(segment), wayIn(next)];
    const turn = cross(way, then);
    isSmooth = Math.abs(turn) < 0.01 && dot(way, then) > 0;
    if (isSmooth) return;
    const corner = segment.at(-1);
    if (Math.abs(turn) < 0.01 ? !isInside : turn > 0) {
      if (join === "round") out.push(...roundTo(corner, normal(way), normal(then), by));
      else out.push([add(corner, add(normal(way), normal(then)), by / (1 + dot(way, then)))]);
    } else out.push([corner]); // The inside: through the corner itself, which leaves no gap.
  });
  return out;
}

/** The outline of a line `width` wide. All go round the same way, so where two cross neither cuts the other. */
function outline({ segments: drawn, closed }, width, { cap, join }) {
  const by = width / 2;
  const real = drawn.filter((s) => s.some((p) => !same(p, s[0])));
  const segments = real.flatMap(pieces);
  const back = segments.map((s) => [...s].reverse()).reverse();
  if (closed) return [side(segments, by, true, join), side(back, by, true, join)];
  const end = (segment) => {
    const [tip, way] = [segment.at(-1), wayOut(segment)];
    const across = normal(way);
    if (cap === "round") return roundTo(tip, across, [-across[0], -across[1]], by);
    const out = cap === "square" ? add(tip, way, by) : tip;
    return [[add(out, across, by), add(out, across, -by)]];
  };
  return [[...side(segments, by, false, join), ...end(segments.at(-1)), ...side(back, by, false, join), ...end(back.at(-1))]];
}

const polygon = ({ segments }) => segments.flatMap((s) => (s.length === 2 ? [s[0]] : [0, 0.25, 0.5, 0.75].map((t) => pointAt(s, t))));

/** What a contour goes round, in square units; below zero the other way. */
function area(contour) {
  const points = polygon(contour);
  return points.reduce((sum, p, i) => sum + cross(p, points[(i + 1) % points.length]) / 2, 0);
}

function contains(contour, [x, y]) {
  const points = polygon(contour);
  return points.reduce((inside, a, i) => {
    const b = points[(i + 1) % points.length];
    return a[1] > y !== b[1] > y && x < a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0]) ? !inside : inside;
  }, false);
}

/** A filled shape goes round as the lines do, and its holes the other way: a symbol knows no other way to say "hole". */
const filled = (contours) =>
  contours.map((contour) => {
    const isHole = contours.filter((other) => other !== contour && contains(other, contour.segments[0][0])).length % 2 === 1;
    return area(contour) > 0 === isHole ? contour.segments.map((s) => [...s].reverse()).reverse() : contour.segments;
  });

/** The outlines of one drawing with lines `width` wide: a list of parts, each with its contours. */
function draw(shapes, width) {
  return shapes.flatMap(({ tag, attributes: a }) => {
    const contours = readShape(tag, a);
    const isFilled = a.fill === "currentColor";
    const isLine = a.stroke === "currentColor";
    if (!isFilled && !isLine) throw new Error(`a <${tag}> with neither fill nor stroke in currentColor`);
    const look = { cap: a["stroke-linecap"] ?? "butt", join: a["stroke-linejoin"] ?? "miter" };
    const line = a["stroke-width"] ? Number(a["stroke-width"]) : width;
    return [...(isFilled ? [filled(contours)] : []), ...(isLine ? contours.map((c) => outline(c, line, look)) : [])];
  });
}

// Writing.

const r = (v) => String(Math.round(v * 100) / 100);

function write(contours, place) {
  let d = "";
  for (const contour of contours) {
    let at = contour[0][0];
    d += `M${place(at)}`;
    for (const [first, ...rest] of contour) {
      if (!same(first, at)) d += `L${place(first)}`;
      if (rest.length) d += `${rest.length === 3 ? "C" : "L"}${rest.map(place).join(" ")}`;
      at = rest.at(-1) ?? first;
    }
    d += "Z";
  }
  return d;
}

function ink(parts) {
  const xs = parts.flat(2).flatMap((s) => (s.length === 4 ? Array.from({ length: 17 }, (_, i) => pointAt(s, i / 16)[0]) : s.map((p) => p[0])));
  return [Math.min(...xs), Math.max(...xs)];
}

function symbol(name, shapes) {
  const guides = [];
  for (const [scale, y] of Object.entries(BASELINE)) {
    guides.push(`<line id="Baseline-${scale}" x1="18" x2="782" y1="${y}" y2="${y}"/>`);
    guides.push(`<line id="Capline-${scale}" x1="18" x2="782" y1="${r(y - CAP_HEIGHT)}" y2="${r(y - CAP_HEIGHT)}"/>`);
  }
  const drawings = [];
  const isLayered = LAYERED.has(name);
  // One width for every weight, so that text beside it does not move when the weight changes.
  const regular = draw(shapes, WEIGHTS.Regular);
  const [left, right] = ink(regular);
  const half = (Math.max(12 - left, right - 12) + SIDE) * UNIT;
  for (const [weight, width] of Object.entries(WEIGHTS)) {
    const x = CENTER_X[weight];
    const y = BASELINE.S - CAP_HEIGHT / 2;
    guides.push(`<line id="left-margin-${weight}-S" x1="${r(x - half)}" x2="${r(x - half)}" y1="50" y2="170"/>`);
    guides.push(`<line id="right-margin-${weight}-S" x1="${r(x + half)}" x2="${r(x + half)}" y1="50" y2="170"/>`);
    const place = (p) => `${r(x + (p[0] - 12) * UNIT)} ${r(y + (p[1] - 12) * UNIT)}`;
    const parts = draw(shapes, width);
    const paths = isLayered
      ? parts.map((part, i) => `<path class="${layers(i).join(" ")}" d="${write(part, place)}"/>`)
      : [`<path d="${write(parts.flat(), place)}"/>`];
    drawings.push(`<g id="${weight}-S">\n${paths.join("\n")}\n</g>`);
  }
  const rules = (isLayered ? regular : []).flatMap((_, i) =>
    layers(i).map((layer) => `.${layer} {-sfsymbols-variable-threshold:${r(i / regular.length)};-sfsymbols-motion-group:0}\n`),
  );
  const version = isLayered ? "6.0" : "3.0";
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600">
${rules.length ? `<style>\n${rules.join("")}</style>\n` : ""}<g id="Notes">
<text id="template-version" x="785" y="575">Template v.${version}</text>
<text x="785" y="590">Generated by scripts/ios-icons.mjs</text>
</g>
<g id="Guides">
${guides.join("\n")}
</g>
<g id="Symbols">
${drawings.join("\n")}
</g>
</svg>
`;
}

function shapesOf(markup) {
  const shapes = [...markup.matchAll(/<(\w+)((?:\s+[\w-]+="[^"]*")*)\s*\/>/g)];
  if (shapes.length !== markup.match(/<\w/g)?.length) throw new Error(`cannot read all of this drawing: ${markup}`);
  return shapes.map(([, tag, list]) => ({
    tag,
    // JSX writes `strokeLinecap`, SVG `stroke-linecap`.
    attributes: Object.fromEntries([...list.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, k, v]) => [k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`), v])),
  }));
}

/** The shapes of `name`; `<use href="#other"/>` in it stands for those of another icon. */
function drawingOf(name, drawn, desktop) {
  const own = drawn.match(new RegExp(`<symbol id="${name}"[^>]*>([\\s\\S]*?)</symbol>`))?.[1];
  if (own) return shapesOf(own).flatMap((shape) => (shape.tag === "use" ? drawingOf(shape.attributes.href.slice(1), drawn, desktop) : [shape]));
  const component = `Icon${name[0].toUpperCase()}${name.slice(1)}`;
  const jsx = desktop.match(new RegExp(`export const ${component}: IconComponent = \\(props\\) => \\(([\\s\\S]*?)\\n\\);`))?.[1];
  if (!jsx) throw new Error(`AppIcon.${name}: neither ${DRAWN} has it nor ${DESKTOP} as ${component}`);
  // The opening tag ends in `{...props}`, or in `small={…}`, the desktop's drawing for 12 px.
  return shapesOf(jsx.split(/\}\s*>\n/)[1].replace("</Svg>", ""));
}

/** Every file of the catalog, by path. */
function render() {
  const [cases, drawn, desktop] = [CASES, DRAWN, DESKTOP].map((path) => readFileSync(join(root, path), "utf8"));
  const names = [...cases.matchAll(/^ {4}case (\w+)$/gm)].map((m) => m[1]);
  const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
  const info = { author: "xcode", version: 1 };
  const files = new Map([[`${CATALOG}/Contents.json`, json({ info })]]);
  for (const name of names) {
    const folder = `${CATALOG}/${name}.symbolset`;
    files.set(`${folder}/Contents.json`, json({ info, symbols: [{ filename: `${name}.svg`, idiom: "universal" }] }));
    files.set(`${folder}/${name}.svg`, symbol(name, drawingOf(name, drawn, desktop)));
  }
  return files;
}

const written = () => {
  const files = readdirSync(join(root, CATALOG), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile() && entry.name !== ".DS_Store");
  return files.map((entry) => join(entry.parentPath, entry.name).slice(root.length));
};

/** What is wrong, as `scripts/guard.mjs` reports it; empty when all is well. */
export function iconProblems() {
  const files = render();
  const there = new Set(written());
  const stale = [...files].filter(([path, text]) => !there.has(path) || readFileSync(join(root, path), "utf8") !== text).map(([path]) => path);
  const extra = [...there].filter((path) => !files.has(path));
  return [...stale, ...extra].map((path) => `${path} is out of date: run \`pnpm icons:gen\``);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const files = render();
  rmSync(join(root, CATALOG), { recursive: true, force: true });
  for (const [path, text] of files) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  console.log(`✓ icons: ${(files.size - 1) / 2} symbols in ${CATALOG}`);
}
