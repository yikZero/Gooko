// How a turn works, in three layers that look the same wherever they stand (docs/design-system.md §10):
//   1. the head: what state the turn is in and for how long
//   2. what the agent said, in ink
//   3. under each thing said, one line for the steps that came of it: at the same edge, muted
// At work it only grows: what shows once stays. Over, it folds into its head, and the answer stands under that. Opened
// again, it is what it was, set in behind a line down its side. What stands where is worked out in turnWork.ts.
import * as stylex from "@stylexjs/stylex";
import { memo, type ReactNode, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { Dot } from "@/components/ui/Dot";
import { Facts } from "@/components/ui/Facts";
import { Fold, FoldChevron } from "@/components/ui/Fold";
import { turnHeadMarker } from "@/theme/markers.stylex";
import { colors, fontSize, layout, lineHeight, motion, radii } from "@/theme/tokens.stylex";
import type { LiveTurn } from "../../../../src/shared/live-turn.ts";
import type { GookoClient } from "../client.ts";
import { language, useT } from "../i18n.ts";
import type { ProcessStep, TurnSegment } from "../turnAssembly.ts";
import { formatTurnDuration } from "../turnFolding.ts";
import {
  answerLast,
  asBefore,
  type FoldedTurn,
  type NowLine,
  nowLine,
  standingSteps,
  stepsOf,
  type Words,
  type WorkGroup,
  withoutOpenThought,
  workGroups,
} from "../turnWork.ts";
import { ReportPictures } from "../views/conversation/ReportPictures.tsx";
import { anyFailed, triggerWords, turnLines } from "../views/conversation/triggerWords.ts";
import { GroupLine } from "./GroupLine.tsx";
import { Markdown } from "./Markdown.tsx";
import { type LineOf, StepBody, StepLine, useLineWords } from "./StepLine.tsx";

/** Gooko's working mark: a 3×3 grid that breathes corner to corner. */
const PIXEL_DELAYS = [0, 120, 240, 120, 240, 360, 240, 360, 480];

/** The first layer, alone where nothing else is known yet. Without `onToggle` there is nothing to open. */
export function TurnHead({
  facts,
  active = false,
  still = false,
  failed = false,
  open = false,
  onToggle,
}: {
  facts: readonly (string | undefined)[];
  active?: boolean;
  /** It is at work but does nothing: it waits for its person. */
  still?: boolean;
  /** It was woken by something that did not end well, and says nothing of it itself. */
  failed?: boolean;
  open?: boolean;
  onToggle?: () => void;
}) {
  return (
    <button
      type="button"
      data-turn-head=""
      {...stylex.props(styles.head, !onToggle && styles.headStatic, turnHeadMarker)}
      aria-expanded={onToggle ? open : undefined}
      disabled={!onToggle}
      onClick={onToggle}
    >
      {active && (
        <span {...stylex.props(styles.mark)} aria-hidden="true">
          {PIXEL_DELAYS.map((delay, i) => (
            <i key={i} {...stylex.props(styles.pixel, still ? styles.pixelStill : styles.pixelDelay(delay))} />
          ))}
        </span>
      )}
      {failed && <Dot tone="idle" />}
      <span {...stylex.props(styles.headWords, active && styles.headWordsActive)}>
        <Facts of={facts} />
      </span>
      <FoldChevron open={open} xstyle={[styles.headChevron, !onToggle && styles.headChevronHidden]} />
    </button>
  );
}

/** A card its person answered, and how many of the turn's segments come before it. It always shows. */
export interface TurnCard {
  readonly key: string;
  readonly at: number;
  readonly node: ReactNode;
}

const NO_CARDS: readonly TurnCard[] = [];
type TriggerStep = Extract<ProcessStep, { kind: "trigger" }>;

export function TurnWork({
  segments,
  cards = NO_CARDS,
  live,
  isWorking,
  folded,
  durationMs,
  broken,
  unanswered = false,
  open,
  onOpenChange,
  client,
  scopeKey,
}: LineOf & {
  /** All of the turn, its answer too. */
  segments: readonly TurnSegment[];
  cards?: readonly TurnCard[];
  /** The turn as the server has it, while it goes on. */
  live?: LiveTurn;
  /** It is at work: its head says so, and its last line what it is at. Not once it only ends its sentence. */
  isWorking: boolean;
  /** It is over, and what it did is in its head. None: all of it stands. */
  folded?: FoldedTurn;
  durationMs?: number;
  /** It did not finish, and nothing else says so. */
  broken?: string;
  /** It ended without a reply: the head then says how the command that woke it went, as nothing else does. */
  unanswered?: boolean;
  /** Whether what is in the head was opened. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT();
  const words = useLineWords();
  const cardAts = useMemo(() => cards.map((card) => card.at), [cards]);
  const kept = folded?.kept;
  const groups = useGroups(segments, cardAts, folded === undefined, kept);
  const last = groups.at(-1);
  const said = useNowAt(isWorking ? live : undefined, last, client);

  const all = useMemo(() => groups.flatMap((group) => group.steps), [groups]);
  const own = useMemo(() => groups.flatMap(stepsOf), [groups]);
  const triggers = useMemo(() => all.flatMap((step) => (step.kind === "trigger" ? [step] : [])), [all]);
  const lines = turnLines(triggers.map((step) => step.trigger));
  const reports = useMemo(() => triggers.flatMap((step) => step.trigger.cards ?? []), [triggers]);

  const isFolded = folded?.hasWork === true;
  const hides = isFolded && (triggers.length > 0 || groups.some((group) => group.key !== kept || stepsOf(group).length > 0));
  const isOpen = isFolded && open && hides;
  const drawn = useDrawn(!isFolded || isOpen);
  // Closed by hand it keeps its line until it is gone; folding by itself it never had one, and its words do not wrap anew.
  const wasOpened = useRef(false);
  wasOpened.current = isFolded && (isOpen || wasOpened.current);
  const isRailed = wasOpened.current;

  const elapsed = live && said.at !== undefined ? ("ms" in live.clock ? live.clock.ms : said.at - live.clock.since) : 0;
  const lasted = useRef(0);
  if (elapsed > 0) lasted.current = elapsed;
  const isAsking = isWorking && live?.now.is === "asking";
  const label = isAsking
    ? t("chat.waitingForAnswer")
    : isWorking
      ? elapsed >= 1000
        ? t("chat.workingFor", { duration: formatTurnDuration(elapsed, language()) })
        : t("chat.working")
      : overLabel(durationMs ?? lasted.current, own, t, words);
  const facts = [triggerWords(lines, t, { outcome: unanswered }), label, broken];
  // Words alone have none once they are all there is.
  const hasHead = (folded === undefined || isFolded) && facts.some(Boolean);
  const drawsHead = useDrawn(hasHead || live !== undefined);

  const of: LineOf = { client, scopeKey };
  const rows: ReactNode[] = [];
  /** Whether a row stands above the next one, and whether one is drawn there: what closes keeps its room while it does. */
  let hasAbove = false;
  let hasDrawnAbove = false;
  const addCards = (from: number, to: number, rails: boolean) => {
    for (const card of cards.filter(({ at }) => at >= from && at <= to)) {
      rows.push(
        <div key={card.key} data-turn-card="" data-turn-railed={rails || undefined} {...stylex.props(styles.card, ...rowStyles(hasAbove, rails))}>
          {card.node}
        </div>,
      );
      hasAbove = true;
      hasDrawnAbove = true;
    }
  };
  for (const [i, group] of groups.entries()) {
    addCards(i === 0 ? 0 : groups[i - 1]!.at + 1, group.at, isOpen);
    const isLast = group === last;
    const isKept = group.key === kept;
    const stands = !isFolded || isOpen || isKept;
    // What a thought led to is told with the step; the one that is thought now is the line's own.
    const steps = isFolded ? stepsOf(group) : standingSteps(isLast && isWorking ? withoutOpenThought(group) : group, isLast);
    const hasLine = steps.length > 0 || (isLast && said.line !== undefined);
    const hasSaid = group.words !== undefined || hasLine;
    const hasWoken = i === 0 && isFolded && triggers.length > 0 && !isKept;
    const hasRow = hasSaid || hasWoken;
    // With more after them, the last words are a row like any other.
    const isOutside = isKept && isLast;
    const rails = isKept ? isOpen && !isLast : isRailed;
    const line = (
      <div {...stylex.props(group.words !== undefined && hasLine && styles.stepsUnder)}>
        <GroupLine
          {...of}
          name={group.key}
          steps={steps}
          now={isLast ? said.line : undefined}
          at={isLast && said.line ? said.at : undefined}
          thought={isLast ? said.thought : undefined}
          isAlone={isFolded && own.length === 1 && own[0]!.kind === "thinking"}
        />
      </div>
    );
    rows.push(
      <Fold
        key={group.key}
        open={stands}
        clip={!isFolded || isKept ? styles.unclipped : undefined}
        xstyle={isOpen && !isKept && styles.openedByHand}
        data-turn-group=""
      >
        {(stands || drawn) && (
          <div
            data-turn-railed={(hasRow && rails) || undefined}
            {...stylex.props(...(hasRow ? rowStyles(isKept ? hasAbove : hasDrawnAbove, rails) : []), isOutside && isOpen && hasAbove && styles.answer)}
          >
            {hasWoken && (
              <div {...stylex.props(styles.woken, hasSaid && styles.wokenOver)}>
                <Woken {...of} steps={triggers} isAll={all.length === 1} />
              </div>
            )}
            {group.words && <Said words={group.words} client={client} streaming={live !== undefined && isLast} isAnswer={isKept || isLast} />}
            {isKept && isFolded ? <Fold open={isOpen}>{drawn && line}</Fold> : line}
          </div>
        )}
      </Fold>,
    );
    hasAbove ||= hasRow && stands;
    hasDrawnAbove ||= hasRow && (stands || drawn);
  }
  addCards(last ? last.at + 1 : 0, Number.POSITIVE_INFINITY, isOpen && kept !== last?.key);

  return (
    <div {...stylex.props(styles.root)} data-active={isWorking || undefined}>
      <Fold open={hasHead} clip={styles.unclipped}>
        {drawsHead && (
          <div {...stylex.props(styles.headRoom)}>
            <TurnHead
              facts={facts}
              active={isWorking}
              still={isAsking}
              failed={live === undefined && unanswered && anyFailed(lines)}
              open={isOpen}
              onToggle={hides ? () => onOpenChange(!isOpen) : undefined}
            />
          </div>
        )}
      </Fold>
      {/* The agent is told that they are seen here. While it works, its steps name what came back without its report. */}
      {reports.length > 0 && <ReportPictures client={client} cards={reports} hidden={isOpen} onShowAll={() => onOpenChange(true)} />}
      {rows}
    </div>
  );
}

/** Where a row stands: as far from the one above as any other is, and behind the line down the side of an opened turn. */
const rowStyles = (hasAbove: boolean, rails: boolean) => [
  styles.row,
  hasAbove && styles.rowNext,
  rails && styles.railed,
  rails && !hasAbove && styles.railedFirst,
];

/** What the head of a turn that is over says: how long it took, else what it did. */
function overLabel(ms: number, steps: readonly ProcessStep[], t: ReturnType<typeof useT>, words: ReturnType<typeof useLineWords>): string {
  if (ms >= 1000) return t("chat.workedFor", { duration: formatTurnDuration(ms, language()) });
  return steps.length > 0 ? words.ofSteps(steps).text : "";
}

/** The groups, each the same object for as long as it is drawn the same: the turn is put together anew with every letter. */
function useGroups(segments: readonly TurnSegment[], cards: readonly number[], stands: boolean, kept: string | undefined): readonly WorkGroup[] {
  const before = useRef<readonly WorkGroup[]>([]);
  return useMemo(() => {
    const found = workGroups(segments, cards);
    const groups = kept === undefined ? found : answerLast(found, kept);
    before.current = asBefore(before.current, stands && groups[0]?.key !== OPENING.key ? [OPENING, ...groups] : groups);
    return before.current;
  }, [segments, cards, stands, kept]);
}
/**
 * What comes before the first words. It has its place from the start, when nothing was said or done yet, and keeps it: a
 * thought that was opened in it may turn out to be of a step further down.
 */
const OPENING: WorkGroup = { key: "after:", at: 0, steps: [] };

interface SaidNow {
  /** What the turn is at, in the line there is for it. */
  readonly line?: NowLine;
  /** The time on the server. */
  readonly at?: number;
  /** What is being thought, when it lets it be read. */
  readonly thought?: string;
}

/** What the turn is at by now: said again each second, for how long it has been, and once it says something else. */
function useNowAt(live: LiveTurn | undefined, group: WorkGroup | undefined, client: GookoClient): SaidNow {
  const [, tick] = useReducer((count: number) => count + 1, 0);
  const counts = live !== undefined;
  const at = counts ? client.serverNow() : 0;
  const { line, changesIn } = live ? nowLine(live, group, at) : {};
  useEffect(() => {
    if (!counts) return;
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [counts]);
  useEffect(() => {
    if (changesIn === undefined) return;
    const timer = setTimeout(tick, changesIn);
    return () => clearTimeout(timer);
  });
  if (!live) return {};
  const part = live.now.is === "thinking" ? live.now.part : undefined;
  const thought = part === undefined ? undefined : live.answer?.parts.find(({ id }) => id === part)?.text;
  return { at, ...(line ? { line } : {}), ...(thought === undefined ? {} : { thought }) };
}

/** Whether what is in the head is drawn: a while after it closes it is not, so a long conversation is made of what shows. */
function useDrawn(shows: boolean): boolean {
  const [drawn, setDrawn] = useState(shows);
  useEffect(() => {
    if (shows) {
      setDrawn(true);
      return;
    }
    const timer = setTimeout(() => setDrawn(false), CLOSED_AFTER_MS);
    return () => clearTimeout(timer);
  }, [shows]);
  return shows || drawn;
}
/** Longer than a fold takes to close. */
const CLOSED_AFTER_MS = 600;

/** What woke the turn, which its head names: what came with it. */
function Woken({ steps, isAll, ...of }: LineOf & { steps: readonly TriggerStep[]; isAll: boolean }) {
  return (
    <>
      {/* A run has cards of its own; and with nothing beside it, one more click would be for nothing. */}
      {steps.map((step) => (step.trigger.cards || isAll ? <StepBody key={step.key} {...of} step={step} /> : <StepLine key={step.key} {...of} step={step} />))}
    </>
  );
}

/** What the agent said, the same wherever it stands: over its steps, and as the answer. */
const Said = memo(function Said({ words, client, streaming, isAnswer }: Pick<LineOf, "client"> & { words: Words; streaming: boolean; isAnswer: boolean }) {
  return (
    <Markdown client={client} files={words.files} streaming={streaming} reply finalAnswer={isAnswer}>
      {words.text}
    </Markdown>
  );
});

const pulse = stylex.keyframes({
  "0%, 100%": { opacity: 1 },
  "50%": { opacity: 0.2 },
});

const styles = stylex.create({
  root: { display: "flex", flexDirection: "column" },
  head: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    width: "fit-content",
    maxWidth: "100%",
    // As high as its words, so what is around it decides the room; a press a little beside them counts too, 24 px high.
    position: "relative",
    height: lineHeight.body,
    "::after": { content: '""', position: "absolute", insetInline: 0, insetBlock: -2 },
    paddingBlock: 0,
    paddingLeft: 0,
    paddingRight: 6,
    borderWidth: 0,
    borderRadius: radii.xs,
    backgroundColor: "transparent",
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    fontWeight: 400,
    // "Working for 1m 09s" ticks every second without the line shifting.
    fontVariantNumeric: "tabular-nums",
    color: { default: colors.muted, ":hover": colors.ink },
    transitionProperty: "color",
    transitionDuration: motion.fast,
    transitionTimingFunction: "ease",
  },
  headStatic: { cursor: "default", color: colors.text },
  headWords: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  headWordsActive: { color: colors.text },
  headChevron: { color: { default: colors.faint, [stylex.when.ancestor(":hover", turnHeadMarker)]: colors.muted } },
  headChevronHidden: { opacity: 0 },
  // Drawn: nine dots in the box of a letter.
  mark: {
    display: "grid",
    gridTemplateColumns: "repeat(3, 2.5px)",
    gridAutoRows: "2.5px",
    gap: 1.5,
    placeContent: "center",
    width: 14,
    height: 13,
    flexShrink: 0,
  },
  pixel: {
    borderRadius: 0.75,
    backgroundColor: colors.accent,
    animationName: {
      default: pulse,
      "@media (prefers-reduced-motion: reduce)": "none",
    },
    animationDuration: "1.2s",
    animationTimingFunction: "ease-in-out",
    animationIterationCount: "infinite",
    animationFillMode: "both",
  },
  pixelDelay: (delay: number) => ({
    animationDelay: `${delay}ms`,
  }),
  pixelStill: { animationName: "none" },
  // What stands as it is, cuts nothing off: a wide table, the ring of what has the focus.
  unclipped: { overflow: "visible" },
  // It was not drawn while it was closed: it grows from nothing all the same.
  openedByHand: {
    gridTemplateRows: { default: "1fr", "@starting-style": "0fr" },
    opacity: { default: 1, "@starting-style": 0 },
  },
  // The other lines are 24 high and 8 apart: with the 6 over the first of them, it looks as far from the head as they do.
  headRoom: { paddingBottom: 4 },
  row: { paddingTop: 6 },
  // Everything in a turn is 8 from what is above it, words and steps alike: what belongs together is told by ink.
  rowNext: { paddingTop: 8 },
  stepsUnder: { paddingTop: 8 },
  // Each row draws its part, the room over it too: down the side it is one line.
  railed: {
    position: "relative",
    paddingLeft: 16,
    "::before": { content: '""', position: "absolute", insetBlock: 0, left: 0, width: 1, backgroundColor: colors.line },
  },
  // The line begins with the first row, not in the room under the head.
  railedFirst: { paddingTop: 0, marginTop: 6 },
  // Further from how it got there than that is from itself.
  answer: { paddingTop: 12 },
  // It stays as what is around it closes, and moves back to the edge meanwhile.
  card: {
    display: "flex",
    flexDirection: "column",
    transitionProperty: "padding-left",
    transitionDuration: { default: motion.panel, "@media (prefers-reduced-motion: reduce)": "0s" },
    transitionTimingFunction: layout.ease,
  },
  woken: { display: "flex", flexDirection: "column", gap: 8 },
  wokenOver: { paddingBottom: 8 },
});
