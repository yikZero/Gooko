// Pure Codex-style turn-folding and the words of a duration, for finished multi-round assistant turns.
// Kept DOM- and React-free so Node unit tests can exercise every folding and timing edge case directly.
import type { EntryStop } from "../../../src/protocol.ts";
import { safeSlice } from "../../../src/shared/message-format.ts";

export type RawTurnSegment<TStep, TFiles> =
  | { readonly kind: "process"; readonly key: string; readonly steps: readonly TStep[] }
  | { readonly kind: "text"; readonly key: string; readonly text: string; readonly files?: TFiles };

export interface FoldedTurnView<TStep, TFiles> {
  /** What it did is in its head; `finalText` alone stands under it. */
  readonly folded: boolean;
  /** What stays under the head: the answer the turn closed with, else the last thing it said. */
  readonly finalText?: Extract<RawTurnSegment<TStep, TFiles>, { kind: "text" }>;
  /** `finalText` is the answer: no steps came after it. */
  readonly answered?: boolean;
}

/**
 * What of a turn that is over stands under its head: the answer. All else it said and did is in the head.
 *
 * A turn can be over without an answer: it gave way to its person's next message, or ended on a card for them. The last
 * thing it said then stays out, as nothing else tells what it was doing. Not one that was `stopped`: that is said on the
 * head. iOS: `MessageParser.foldFinishedSegments`.
 *
 * `isAside`: a step that is no work of the turn's (its memory was organized): after the answer it does not make the
 * answer one of the things said on the way, and alone it is nothing to head.
 */
export function foldTurnSegments<TStep, TFiles>(
  segments: readonly RawTurnSegment<TStep, TFiles>[],
  stopped = false,
  isAside: (step: TStep) => boolean = () => false,
): FoldedTurnView<TStep, TFiles> {
  const normalized = segments.filter((seg) => seg.kind === "process" || seg.text.trim().length > 0);
  const works = (seg: RawTurnSegment<TStep, TFiles>) => seg.kind === "process" && !seg.steps.every(isAside);

  // Pure text answer (no thinking/tool process at all): render as-is.
  if (!normalized.some(works)) {
    return { folded: false };
  }

  const answered = normalized.findLast((seg) => seg.kind === "text" || works(seg))!.kind === "text";
  const finalText = answered || !stopped ? normalized.findLast((seg) => seg.kind === "text") : undefined;
  return { folded: true, finalText, answered };
}

/**
 * What a turn at work has under its head by now, by its segments' keys: all but the latest thing said and the steps
 * since. A new thing said takes the place of the one before it only once it is whole: a step follows it, or it is no
 * longer being written (`writes`: the turn's last words are). The steps between the two go as its first words come, in
 * their room. iOS: `MessageParser.LiveFold`.
 */
export function foldedWhileLive(segments: readonly { readonly kind: "process" | "text"; readonly key: string }[], writes: boolean): ReadonlySet<string> {
  const said = segments.flatMap((seg, at) => (seg.kind === "text" ? [at] : []));
  const last = said.at(-1);
  if (last === undefined) return new Set();
  const isWriting = writes && last === segments.length - 1;
  const shown = isWriting ? (said.at(-2) ?? last) : last;
  return new Set(segments.filter((seg, at) => at < shown || (at < last && seg.kind === "process")).map((seg) => seg.key));
}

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

interface FoldableThought {
  readonly kind: "thinking";
  readonly key: string;
  readonly text: string;
  readonly streaming?: boolean;
  readonly duration?: number;
}

/**
 * Joins back-to-back thoughts, then hands a finished thought to the tool step it led to (`thought` on that step), so the
 * steps read as what was done instead of "thought, step, thought, step". One before words or the end, and the one
 * streaming now, stay thoughts.
 */
export function foldThoughts<T extends { readonly kind: string }>(
  steps: readonly (T | FoldableThought)[],
): (T | FoldableThought | (T & { readonly thought: { readonly text: string; readonly duration?: number } }))[] {
  const joined: (T | FoldableThought)[] = [];
  for (const step of steps) {
    const prev = joined[joined.length - 1];
    if (step.kind === "thinking" && prev?.kind === "thinking" && !(prev as FoldableThought).streaming) {
      const a = prev as FoldableThought;
      const b = step as FoldableThought;
      const duration = a.duration !== undefined || b.duration !== undefined ? (a.duration ?? 0) + (b.duration ?? 0) : undefined;
      joined[joined.length - 1] = { ...b, text: `${a.text.trim()}\n\n${b.text.trim()}`, ...(duration !== undefined ? { duration } : {}) };
    } else {
      joined.push(step);
    }
  }
  const out: (T | FoldableThought | (T & { readonly thought: { readonly text: string; readonly duration?: number } }))[] = [];
  for (let i = 0; i < joined.length; i++) {
    const step = joined[i]!;
    const next = joined[i + 1];
    if (step.kind === "thinking" && next?.kind === "tool") {
      const thought = step as FoldableThought;
      if (!thought.streaming) {
        out.push({ ...(next as T), thought: { text: thought.text.trim(), ...(thought.duration !== undefined ? { duration: thought.duration } : {}) } });
        i += 1;
        continue;
      }
    }
    out.push(step);
  }
  return out;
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

export type TurnStop = EntryStop | { readonly kind: "cut" };

/**
 * Resolves how a turn's last assistant entry ended: server-projected `EntryStop` (`aborted`/`length`/`error`),
 * or `"cut"` when the entry expected tool results that never arrived after streaming ended.
 */
export function resolveTurnStop(stop: EntryStop | undefined, expectingTools: boolean | undefined, unanswered: boolean): TurnStop | undefined {
  if (stop) return stop;
  return expectingTools && unanswered ? { kind: "cut" } : undefined;
}
