// The words of a duration, and when a long text is cut to its first or last lines.
// Kept DOM- and React-free so Node unit tests can exercise every edge case directly.
import { safeSlice } from "../../../src/shared/message-format.ts";

// `Intl.DurationFormat` is in Chromium since 129 and Node since 23; TypeScript's es2024 lib does not declare it yet.
type DurationFormat = { format(duration: { hours?: number; minutes?: number; seconds?: number }): string };
type DurationFormatConstructor = new (locale: string, options: { style: "narrow"; secondsDisplay?: "always" }) => DurationFormat;
const DurationFormatImpl: DurationFormatConstructor | undefined = Reflect.get(Intl, "DurationFormat");
const durationFormats = new Map<string, DurationFormat>();

/** Chinese in the app's own words, as iOS has them (`duration.*`): `Intl` writes "5分钟48秒", without the spaces around numbers. */
const CHINESE_UNITS = { hours: "小时", minutes: "分", seconds: "秒" } as const;

/**
 * Whole seconds as a short duration in `lang`'s words: "5m 48s", "5 分 48 秒", "1h 2m", "0s". Hours drop the seconds;
 * units that are 0 are left out.
 */
export function formatSeconds(totalSec: number, lang: string): string {
  const sec = Math.max(0, Math.round(totalSec));
  const hours = Math.floor(sec / 3600);
  const minutes = Math.floor((sec % 3600) / 60);
  const seconds = sec % 60;
  const parts = hours > 0 ? { hours, minutes } : minutes > 0 ? { minutes, seconds } : { seconds };
  const units = Object.entries(parts).filter(([, value], i) => i === 0 || value > 0);
  if (lang.startsWith("zh")) return units.map(([unit, value]) => `${value} ${CHINESE_UNITS[unit as keyof typeof CHINESE_UNITS]}`).join(" ");
  if (!DurationFormatImpl) {
    // Not in this runtime: the narrow English form.
    return units.map(([unit, value]) => `${value}${unit[0]}`).join(" ");
  }
  // Units that are 0 are left out, which would leave nothing of 0 seconds: that one writes its 0.
  const zero = sec === 0;
  const key = `${lang}|${zero}`;
  let format = durationFormats.get(key);
  if (!format) {
    format = new DurationFormatImpl(lang, zero ? { style: "narrow", secondsDisplay: "always" } : { style: "narrow" });
    durationFormats.set(key, format);
  }
  return format.format(parts);
}

/** Elapsed work as a short duration in `lang`'s words ("5m 48s", "5 分 48 秒"), at least a second. */
export function formatTurnDuration(ms: number, lang: string): string {
  return formatSeconds(Math.max(1, Math.round(ms / 1000)), lang);
}

/** How long one step took ("1.4s", from a minute on "1m 12s"); nothing under a second, which says nothing about a step. */
export function formatStepDuration(ms: number, lang: string): string | undefined {
  if (ms < 1000) return undefined;
  return ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : formatTurnDuration(ms, lang);
}

/** In whole minutes, for what a row says and moves on once a minute ("14 分", "2h 5m"); empty within the first. */
export function formatMinutes(ms: number, lang: string): string {
  const minutes = Math.floor(ms / 60_000);
  return minutes < 1 ? "" : formatSeconds(minutes * 60, lang);
}

/** Max visible text height (10 lines of 24px) for a collapsed long user message, matching iOS's 10-line fold. */
export const USER_MESSAGE_COLLAPSED_HEIGHT = 240;

/** Collapse only when natural height clears the cap by >2 lines, avoiding a toggle that hides less than its own height. */
export const USER_MESSAGE_COLLAPSE_THRESHOLD = USER_MESSAGE_COLLAPSED_HEIGHT + 48;

const MIN_CANDIDATE_CHARS = 140;
const MIN_CANDIDATE_NEWLINES = 8;

/**
 * Fast lower-bound pre-filter so short user bubbles skip DOM measurement and ResizeObserver overhead.
 * Even in a narrow split-view column, text below both thresholds cannot exceed `USER_MESSAGE_COLLAPSE_THRESHOLD`.
 */
export function mightNeedUserMessageCollapse(text: string): boolean {
  if (text.length >= MIN_CANDIDATE_CHARS) return true;
  let newlines = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      newlines += 1;
      if (newlines >= MIN_CANDIDATE_NEWLINES) return true;
    }
  }
  return false;
}

/** True when a user message's rendered text height warrants collapsing behind a "Show all" toggle. */
export function shouldCollapseUserMessageHeight(scrollHeight: number): boolean {
  return Number.isFinite(scrollHeight) && scrollHeight > USER_MESSAGE_COLLAPSE_THRESHOLD;
}

/** What a long tool text shows before it is opened whole. */
export interface TextPreview {
  readonly text: string;
  /** Whole lines left out (0 when only a long line was cut). */
  readonly hiddenLines: number;
  readonly cut: boolean;
}

/**
 * The first lines of a long tool text, or the last (a command's output, where its result is), and no more than `chars`
 * characters of them: a preview at a fixed size, opened whole in place instead of scrolling inside a box.
 */
export function previewText(text: string, lines: number, chars: number, from: "head" | "tail"): TextPreview {
  const all = text.trimEnd().split("\n");
  // One line more than the preview shows whole: the control would take the line it hides.
  const picked = all.length <= lines + 1 ? all : from === "head" ? all.slice(0, lines) : all.slice(-lines);
  let shown = picked.join("\n");
  let cut = picked.length < all.length;
  let kept = picked.length;
  if (shown.length > chars) {
    shown = from === "head" ? `${safeSlice(shown, 0, chars)}…` : `…${safeSlice(shown, shown.length - chars)}`;
    kept = shown.split("\n").length;
    cut = true;
  }
  return { text: cut ? shown : text.trimEnd(), hiddenLines: all.length - kept, cut };
}
