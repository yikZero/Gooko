// Gooko's picture, awake: subtle breathing, layered spring-damped parallax gaze (nostrils, eye sockets, eyes, and split
// catchlights), true curved upper/lower eyelid blinking (matching the body gradient inside each eye's clip), occasional
// idle glances, and a playful bounce when clicked. Outer body edges stay unpromoted so Chromium's superellipse clip
// stays razor-sharp with zero subpixel corner fringe. Only on first-run setup's welcome screen; with reduced motion it
// stays the still picture.

import * as stylex from "@stylexjs/stylex";
import { useEffect, useId, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { colors } from "@/theme/tokens.stylex";
import artwork from "../../assets/gooko-avatar.svg?raw";

const SVG_NS = "http://www.w3.org/2000/svg";
const SIZE = 56;
/** Cozy, readable eyelid blink: ~135 ms close, ~65 ms soft rest, ~200 ms velvety reopen. */
const BLINK = 400;
/** The second eye follows the first by this much, so a blink looks alive. */
const STAGGER = 16;
/** Where the open lids wait: 2 units outside the clip of their eye, so a blink shows from its first frame. */
const UPPER_OPEN_Y = -232;
const LOWER_OPEN_Y = 90;
const BOUNCE = 480;
/** A little over 1 px at the size it shows: less only shimmers. */
const BREATH = -18;

/** Movement amplitudes in the SVG's own 1024-unit space (interior features only, never crossing the outer clip edge). */
const NOSTRIL_SHIFT = 10;
const EYES_SHIFT = 16;
const MAIN_GLINT_SHIFT = 28;
const SUB_GLINT_SHIFT = 13;
/** The head inside the SVG is drawn rotated +20°; undo that for elements inside its local group. */
const TILT = (-20 * Math.PI) / 180;
const COS_TILT = Math.cos(TILT);
const SIN_TILT = Math.sin(TILT);

const EYE_SPECS = [
  { key: "l", cx: 350, cy: 416, rx: 141, ry: 157 },
  { key: "r", cx: 674, cy: 416, rx: 141, ry: 157 },
] as const;

interface EyeLidRig {
  readonly upper: SVGPathElement;
  readonly lower: SVGPathElement;
  readonly crease: SVGPathElement;
}

interface Rig {
  readonly faceBreath: SVGGElement;
  readonly shadeBreath: SVGGElement;
  readonly nostrils: readonly SVGElement[];
  /** The light under the nostrils, painted with the skin: it goes where they go. */
  readonly nostrilLight: SVGGElement;
  readonly eyes: SVGGElement;
  readonly shade: SVGGElement;
  readonly lidsGroup: SVGGElement;
  readonly lids: readonly EyeLidRig[];
  readonly mainGlints: readonly SVGElement[];
  readonly subGlints: readonly SVGElement[];
}

function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

function buildRig(svg: SVGSVGElement, idPrefix: string): Rig | undefined {
  const defs = svg.querySelector("defs");
  const groups = [...svg.children].filter((el): el is SVGGElement => el.tagName.toLowerCase() === "g");
  const faceLayer = groups[2];
  const eyes = svg.querySelector<SVGGElement>("#eyes");
  const shade = svg.querySelector<SVGGElement>("#shade");
  const glints = svg.querySelector<SVGGElement>("#glints");
  if (!defs || !faceLayer || !eyes || !shade || !glints) return undefined;

  // Build real upper + lower eyelids clipped strictly to each eyeball ellipse so blinking sweeps frog skin smoothly
  // over the glossy eye and meets in a soft curved crease (instead of squashing the eyeball into a straight black line).
  const lidsGroup = svgEl("g", {});
  const lids: EyeLidRig[] = [];

  for (const { key, cx, cy, rx, ry } of EYE_SPECS) {
    const clipId = `${idPrefix}-lid-${key}`;
    const clip = svgEl("clipPath", { id: clipId });
    clip.append(svgEl("ellipse", { cx, cy, rx, ry }));
    defs.append(clip);

    const eyeClip = svgEl("g", { "clip-path": `url(#${clipId})` });
    const left = cx - rx - 20;
    const right = cx + rx + 20;
    const meetY = cy + 44;
    const sagY = cy + 98;

    // Slight vertical overlap (meetY ± 2) prevents any dark hairline from leaking between the closed lids.
    const upper = svgEl("path", {
      d: `M ${left} ${cy - ry - 40} H ${right} V ${meetY + 2} Q ${cx} ${sagY + 2} ${left} ${meetY + 2} Z`,
      fill: "url(#gooko-body)",
    });
    upper.style.transform = `translateY(${UPPER_OPEN_Y}px)`;

    const lower = svgEl("path", {
      d: `M ${left} ${cy + ry + 40} H ${right} V ${meetY - 2} Q ${cx} ${sagY - 2} ${left} ${meetY - 2} Z`,
      fill: "url(#gooko-body)",
    });
    lower.style.transform = `translateY(${LOWER_OPEN_Y}px)`;

    // Soft rounded sleeping-arc crease reusing the eye socket's own dark green from the SVG.
    const creaseColor = shade.querySelectorAll("ellipse")[1]?.getAttribute("fill") ?? "url(#gooko-eye)";
    const creaseLeft = cx - rx + 12;
    const creaseRight = cx + rx - 12;
    const crease = svgEl("path", {
      d: `M ${creaseLeft} ${meetY} Q ${cx} ${sagY - 2} ${creaseRight} ${meetY}`,
      fill: "none",
      stroke: creaseColor,
      "stroke-opacity": "0.85",
      "stroke-width": "15",
      "stroke-linecap": "round",
    });
    crease.style.opacity = "0";

    eyeClip.append(upper, lower, crease);
    lidsGroup.append(eyeClip);
    lids.push({ upper, lower, crease });
  }

  // Wrap only interior facial features (never the outer body path) so the superellipse clip stays razor-sharp.
  const nostrils = [...faceLayer.children].filter((el): el is SVGElement => el.tagName.toLowerCase() === "ellipse");
  const faceBreath = svgEl("g", {});
  faceLayer.append(faceBreath);
  faceBreath.append(...nostrils, eyes, glints, lidsGroup);

  const shadeBreath = svgEl("g", {});
  shade.replaceWith(shadeBreath);
  shadeBreath.append(shade);

  // They follow the shade in the skin's own group, and are the only ellipses there.
  const lights = [...(shadeBreath.parentElement?.children ?? [])].filter((el) => el.tagName.toLowerCase() === "ellipse" && el.getAttribute("ry") === "18");
  const nostrilLight = svgEl("g", {});
  lights[0]?.before(nostrilLight);
  nostrilLight.append(...lights);

  const mainGlints = [...glints.querySelectorAll<SVGElement>("ellipse")];
  const subGlints = [...glints.querySelectorAll<SVGElement>("circle")];
  return { faceBreath, shadeBreath, nostrils, nostrilLight, eyes, shade, lidsGroup, lids, mainGlints, subGlints };
}

const REDUCED = "(prefers-reduced-motion: reduce)";
/** Follows the setting while the face shows. */
const useReducedMotion = () =>
  useSyncExternalStore(
    (changed) => {
      const query = matchMedia(REDUCED);
      query.addEventListener("change", changed);
      return () => query.removeEventListener("change", changed);
    },
    () => matchMedia(REDUCED).matches,
  );

export function GookoFace() {
  const host = useRef<HTMLSpanElement>(null);
  const rigRef = useRef<Rig | undefined>(undefined);
  const idPrefix = useId().replace(/[^a-zA-Z0-9_-]/g, "");

  // The same artwork as everywhere else, mounted inline so its interior layers can animate smoothly.
  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const svg = document.importNode(new DOMParser().parseFromString(artwork, "image/svg+xml").documentElement, true);
    svg.setAttribute("width", "100%");
    svg.setAttribute("height", "100%");
    svg.removeAttribute("role");
    svg.removeAttribute("aria-label");
    if (svg instanceof SVGSVGElement) {
      svg.style.display = "block";
      el.replaceChildren(svg);
      rigRef.current = buildRig(svg, idPrefix);
    }
  }, [idPrefix]);

  const still = useReducedMotion();
  useEffect(() => {
    const el = host.current;
    const rig = rigRef.current;
    if (!el || !rig || still) return;

    // Gentle breathing on the interior facial features (eyes, sockets, nostrils, glints, and lids move together).
    const breathTiming: KeyframeAnimationOptions = { duration: 2100, iterations: Number.POSITIVE_INFINITY, direction: "alternate", easing: "ease-in-out" };
    const breathe = (part: SVGElement, y: number) => part.animate([{ transform: "translateY(0px)" }, { transform: `translateY(${y}px)` }], breathTiming);
    const running = new Set<Animation>([breathe(rig.faceBreath, BREATH), breathe(rig.shadeBreath, BREATH), breathe(rig.nostrilLight, BREATH)]);
    const play = (part: Element, frames: Keyframe[], timing: KeyframeAnimationOptions) => {
      const animation = part.animate(frames, timing);
      running.add(animation);
      animation.onfinish = () => running.delete(animation);
    };
    /** Blinks and bounces end before the next begins: a second one on top would snap closed eyes open. */
    let busyUntil = 0;
    const free = (ms: number) => {
      const now = performance.now();
      if (now < busyUntil) return false;
      busyUntil = now + ms;
      return true;
    };

    const blink = (delay = 0) => {
      // Natural eyelid blink: smooth 135 ms close, calm 65 ms curved rest, unhurried 200 ms lift.
      // A tiny 16 ms stagger between the two eyes keeps it feeling organic rather than mechanical.
      rig.lids.forEach((lid, i) => {
        const d = delay + i * STAGGER;
        play(
          lid.upper,
          [
            { transform: `translateY(${UPPER_OPEN_Y}px)`, easing: "cubic-bezier(0.4, 0, 0.7, 0.2)" },
            { transform: "translateY(0px)", offset: 0.34, easing: "linear" },
            { transform: "translateY(0px)", offset: 0.5, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
            { transform: `translateY(${UPPER_OPEN_Y}px)` },
          ],
          { duration: BLINK, delay: d },
        );
        play(
          lid.lower,
          [
            { transform: `translateY(${LOWER_OPEN_Y}px)`, easing: "cubic-bezier(0.4, 0, 0.7, 0.2)" },
            { transform: "translateY(0px)", offset: 0.34, easing: "linear" },
            { transform: "translateY(0px)", offset: 0.5, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
            { transform: `translateY(${LOWER_OPEN_Y}px)` },
          ],
          { duration: BLINK, delay: d },
        );
        // Only while the lids meet: earlier or later it would float over the open eye.
        play(
          lid.crease,
          [
            { opacity: 0 },
            { opacity: 0, offset: 0.32 },
            { opacity: 1, offset: 0.34 },
            { opacity: 1, offset: 0.5 },
            { opacity: 0, offset: 0.52 },
            { opacity: 0 },
          ],
          { duration: BLINK, delay: d },
        );
      });
      // Socket shadow relaxes softly while the lids are closed.
      play(rig.shade, [{ opacity: 1 }, { opacity: 0.52, offset: 0.36 }, { opacity: 0.52, offset: 0.52 }, { opacity: 1 }], { duration: BLINK, delay });
    };

    const bounce = () => {
      // Bounce the whole squircle gently like a tactile app icon, keeping its clipped corners crisp.
      if (!free(Math.max(BOUNCE, 2 * BLINK + 90 + STAGGER))) return;
      play(
        el,
        [
          { transform: "translateY(0px) scale(1, 1)" },
          { transform: "translateY(1px) scale(1.03, 0.96)", offset: 0.22, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
          { transform: "translateY(-3px) rotate(-2deg) scale(0.98, 1.03)", offset: 0.56, easing: "cubic-bezier(0.34, 1.4, 0.64, 1)" },
          { transform: "translateY(0.5px) rotate(0.8deg) scale(1.01, 0.99)", offset: 0.82, easing: "ease-out" },
          { transform: "translateY(0px) rotate(0deg) scale(1, 1)" },
        ],
        { duration: BOUNCE },
      );
      blink(0);
      blink(BLINK + 90);
    };

    // Spring-damped parallax gaze that stops its frames once settled.
    let targetX = 0;
    let targetY = 0;
    let curX = 0;
    let curY = 0;
    let velX = 0;
    let velY = 0;
    let targetLift = 0;
    let curLift = 0;
    let velLift = 0;
    let raf = 0;
    let lastFrame = 0;
    let hovered = false;
    let lastPointerAt = performance.now();

    const applyPose = (x: number, y: number, lift: number) => {
      const lx = x * COS_TILT - y * SIN_TILT;
      const ly = x * SIN_TILT + y * COS_TILT;
      const nostrilTx = `${(lx * NOSTRIL_SHIFT).toFixed(2)}px ${(ly * NOSTRIL_SHIFT + lift * 0.6).toFixed(2)}px`;
      for (const nostril of [...rig.nostrils, rig.nostrilLight]) nostril.style.translate = nostrilTx;
      const eyeTx = `${(lx * EYES_SHIFT).toFixed(2)}px ${(ly * EYES_SHIFT + lift).toFixed(2)}px`;
      rig.eyes.style.translate = eyeTx;
      rig.shade.style.translate = eyeTx;
      rig.lidsGroup.style.translate = eyeTx;
      const mainTx = `${(lx * MAIN_GLINT_SHIFT).toFixed(2)}px ${(ly * MAIN_GLINT_SHIFT + lift).toFixed(2)}px`;
      const subTx = `${(lx * SUB_GLINT_SHIFT).toFixed(2)}px ${(ly * SUB_GLINT_SHIFT + lift).toFixed(2)}px`;
      for (const glint of rig.mainGlints) glint.style.translate = mainTx;
      for (const glint of rig.subGlints) glint.style.translate = subTx;
    };

    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.004, (now - lastFrame) / 1000));
      lastFrame = now;
      // A little under critical damping: a crisp follow with a hint of weight.
      const stiffness = 135;
      const damping = 18;
      velX += ((targetX - curX) * stiffness - velX * damping) * dt;
      velY += ((targetY - curY) * stiffness - velY * damping) * dt;
      velLift += ((targetLift - curLift) * stiffness - velLift * damping) * dt;
      curX += velX * dt;
      curY += velY * dt;
      curLift += velLift * dt;

      const settled =
        Math.abs(targetX - curX) < 0.002 &&
        Math.abs(targetY - curY) < 0.002 &&
        Math.abs(targetLift - curLift) < 0.05 &&
        Math.abs(velX) < 0.005 &&
        Math.abs(velY) < 0.005 &&
        Math.abs(velLift) < 0.1;
      if (settled) {
        curX = targetX;
        curY = targetY;
        curLift = targetLift;
        velX = 0;
        velY = 0;
        velLift = 0;
        applyPose(curX, curY, curLift);
        raf = 0;
        return;
      }
      applyPose(curX, curY, curLift);
      raf = requestAnimationFrame(tick);
    };

    const wake = () => {
      if (raf) return;
      lastFrame = performance.now();
      raf = requestAnimationFrame(tick);
    };

    let blinkTimer = 0;
    const scheduleBlink = (ms: number) => {
      blinkTimer = window.setTimeout(() => {
        const twice = Math.random() < 0.22;
        if (!document.hidden && free((twice ? 2 * BLINK + 95 : BLINK) + STAGGER)) {
          blink();
          if (twice) blink(BLINK + 95);
        }
        scheduleBlink(3400 + Math.random() * 3600);
      }, ms);
    };
    scheduleBlink(1200);

    // When the pointer hasn't moved for a few seconds, glance gently back to center or take a curious look around.
    let glanceTimer = 0;
    let glanceBackTimer = 0;
    const scheduleGlance = (ms: number) => {
      glanceTimer = window.setTimeout(() => {
        if (!document.hidden && !hovered && performance.now() - lastPointerAt > 3600) {
          const angle = Math.random() * Math.PI * 2;
          const dist = 0.28 + Math.random() * 0.34;
          targetX = Math.cos(angle) * dist;
          targetY = Math.sin(angle) * dist * 0.65 - 0.1;
          wake();
          glanceBackTimer = window.setTimeout(
            () => {
              if (performance.now() - lastPointerAt > 3600) {
                targetX = 0;
                targetY = 0;
                wake();
              }
            },
            1100 + Math.random() * 900,
          );
        }
        scheduleGlance(4200 + Math.random() * 3400);
      }, ms);
    };
    scheduleGlance(4500);

    const onPointerMove = (event: PointerEvent) => {
      lastPointerAt = performance.now();
      const box = el.getBoundingClientRect();
      const dx = event.clientX - (box.left + box.width / 2);
      const dy = event.clientY - (box.top + box.height / 2);
      const dist = Math.hypot(dx, dy) || 1;
      // Soft radial falloff: gentle near the face, reaches full gaze smoothly across the window.
      const reach = 1 - Math.exp(-dist / 150);
      targetX = (dx / dist) * reach;
      targetY = (dy / dist) * reach;
      wake();
    };

    const onPointerLeaveWindow = () => {
      targetX = 0;
      targetY = 0;
      wake();
    };

    const onEnter = () => {
      hovered = true;
      targetLift = -10;
      wake();
    };

    const onLeave = () => {
      hovered = false;
      targetLift = 0;
      wake();
    };

    window.addEventListener("pointermove", onPointerMove);
    document.documentElement.addEventListener("pointerleave", onPointerLeaveWindow);
    el.addEventListener("pointerenter", onEnter);
    el.addEventListener("pointerleave", onLeave);
    el.addEventListener("click", bounce);
    return () => {
      for (const animation of running) animation.cancel();
      applyPose(0, 0, 0);
      if (raf) cancelAnimationFrame(raf);
      clearTimeout(blinkTimer);
      clearTimeout(glanceTimer);
      clearTimeout(glanceBackTimer);
      window.removeEventListener("pointermove", onPointerMove);
      document.documentElement.removeEventListener("pointerleave", onPointerLeaveWindow);
      el.removeEventListener("pointerenter", onEnter);
      el.removeEventListener("pointerleave", onLeave);
      el.removeEventListener("click", bounce);
    };
  }, [still]);

  return <span ref={host} aria-hidden="true" {...stylex.props(styles.face)} />;
}

const styles = stylex.create({
  face: {
    display: "block",
    flexShrink: 0,
    width: SIZE,
    height: SIZE,
    // The curve of the app's icon: a longer, flatter corner than a circle's.
    borderRadius: 20,
    cornerShape: "superellipse(1.7)",
    overflow: "hidden",
    position: "relative",
    // Dark-mode-only hairline so the deep-navy top separates from dark surfaces while light mode stays clean.
    "::after": {
      content: '""',
      position: "absolute",
      inset: 0,
      borderRadius: "inherit",
      cornerShape: "superellipse(1.7)",
      boxShadow: `inset 0 0 0 1px ${colors.darkHairline}`,
      pointerEvents: "none",
    },
  },
});
