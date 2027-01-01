// How a turn works, in three layers that look the same wherever they stand (docs/design-system.md §10):
//   1. the head: what state the turn is in and for how long; it opens the rest
//   2. what the agent said: at the edge of the reply, in ink
//   3. its steps: set in and muted; the one it is on is in ink
// Closed, at work there is the latest thing said and the step it is on, whose line changes its words in place; over, there
// is the answer. Opened, each thing said has one line of what was done for it, and that line opens on the steps.
// What stands where is worked out in turnWork.ts.
import * as stylex from "@stylexjs/stylex";
import { Fragment, type MouseEvent, memo, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Dot } from "@/components/ui/Dot";
import { Facts } from "@/components/ui/Facts";
import { Fold, FoldChevron } from "@/components/ui/Fold";
import { turnHeadMarker } from "@/theme/markers.stylex";
import { colors, fontSize, layout, lineHeight, motion, radii } from "@/theme/tokens.stylex";
import { language, useT } from "../i18n.ts";
import type { ProcessStep, TurnSegment } from "../turnAssembly.ts";
import { formatTurnDuration } from "../turnFolding.ts";
import {
  answeredGroups,
  isRunning,
  isTool,
  lineIds,
  nowAt,
  type Standing,
  standingAtWork,
  thoughtLine,
  type Words,
  type WorkGroup,
  type WorkItem,
  workGroups,
  workItems,
} from "../turnWork.ts";
import { ReportPictures } from "../views/conversation/ReportPictures.tsx";
import { RunReports } from "../views/conversation/RunResultCards.tsx";
import { TriggerDetailContent } from "../views/conversation/systemTriggers.tsx";
import { anyFailed, triggerWords, turnLines } from "../views/conversation/triggerWords.ts";
import { Markdown } from "./Markdown.tsx";
import { ThoughtText } from "./StepDetail.tsx";
import { type LineOf, OwnStepLine, RunLine, StepLine } from "./StepLine.tsx";
import { useOpenLines } from "./useOpenLines.ts";

/** What the head of a finished turn says of its steps: how long they took, else what they were. */
function settledLabel(steps: readonly ProcessStep[], durationMs: number | undefined, t: ReturnType<typeof useT>): string {
  if (durationMs !== undefined && durationMs >= 1000) return t("chat.workedFor", { duration: formatTurnDuration(durationMs, language()) });
  // What woke it is in the head already.
  const own = steps.filter((step) => step.kind !== "trigger");
  if (own.length === 0) return "";
  // Reading on from the middle of a turn whose memory was organized before its first step.
  if (own.every((step) => step.kind === "organized")) return t("chat.memoryOrganized");
  const tools = own.filter((step) => step.kind === "tool").length;
  if (tools === 0) return t("chat.thought");
  return t(own.some((step) => step.kind === "thinking") ? "chat.processBoth" : "chat.processTools", { count: tools });
}

/** Gooko's working mark: a 3×3 grid that breathes corner to corner. */
const PIXEL_DELAYS = [0, 120, 240, 120, 240, 360, 240, 360, 480];

/** The first layer, alone where nothing else is known yet. Without `onToggle` there is nothing to open. */
export function TurnHead({
  facts,
  active = false,
  failed = false,
  open = false,
  opensUp = false,
  onToggle,
}: {
  facts: readonly (string | undefined)[];
  active?: boolean;
  /** It was woken by something that did not end well, and says nothing of it itself. */
  failed?: boolean;
  open?: boolean;
  /** What it opens is over what shows already, which stays where it is (Conversation.tsx, handleToggleClick). */
  opensUp?: boolean;
  onToggle?: () => void;
}) {
  return (
    <button
      type="button"
      data-turn-head=""
      data-opens-up={opensUp ? "" : undefined}
      {...stylex.props(styles.head, !onToggle && styles.headStatic, turnHeadMarker)}
      aria-expanded={onToggle ? open : undefined}
      disabled={!onToggle}
      onClick={onToggle}
    >
      {active && (
        <span {...stylex.props(styles.mark)} aria-hidden="true">
          {PIXEL_DELAYS.map((delay, i) => (
            <i key={i} {...stylex.props(styles.pixel, styles.pixelDelay(delay))} />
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

/** An answered card, and how many of the turn's segments come before it. It always shows. */
export interface TurnCard {
  readonly key: string;
  readonly at: number;
  readonly node: ReactNode;
}

/** The open thought while it is thought: it has no step yet that it could go by. */
const LIVE_THOUGHT = "live-thought";
const NO_CARDS: readonly TurnCard[] = [];

export function TurnWork({
  segments,
  cards = NO_CARDS,
  hasHead,
  atWork,
  answer,
  active,
  streaming = false,
  writes = false,
  activeLabel,
  note,
  startedAt,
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
  /** Words alone need none. */
  hasHead: boolean;
  /** It is at work, or where it broke off: its latest words and step show. `underHead`: the segments that do not any more. */
  atWork?: { readonly underHead: ReadonlySet<string> };
  /** Over: the words that stand under the head. None: of a turn without a head all do, of one with a head nothing does. */
  answer?: string;
  /** It works: the head says so, and for how long. */
  active: boolean;
  /** Its last words may be still being written. */
  streaming?: boolean;
  /** They are, right now. */
  writes?: boolean;
  /** What the head says in place of how long it has been at work: that it waits on its person. */
  activeLabel?: string;
  /** What is said in place of the step: which retry it is. */
  note?: string;
  /** When the live turn began: the head counts up from it. */
  startedAt?: number;
  durationMs?: number;
  /** It did not finish, and nothing else says so. */
  broken?: string;
  /** It ended without a reply: the head then says how the command that woke it went, as nothing else does. */
  unanswered?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT();
  const now = useNow(active);
  const underHead = atWork?.underHead;
  const cardAts = useMemo(() => cards.map((card) => card.at), [cards]);
  const groups = useMemo(() => {
    const all = workGroups(segments, cardAts);
    return underHead || answer === undefined ? all : answeredGroups(all, answer);
  }, [segments, cardAts, underHead, answer]);
  const standing = useMemo<readonly Standing[]>(
    () =>
      underHead
        ? standingAtWork(groups, underHead)
        : groups.map(({ words }) => ({ words: words !== undefined && (!hasHead || words.key === answer), line: false })),
    [groups, underHead, hasHead, answer],
  );

  const waits = activeLabel !== undefined;
  const lastAt = groups.length - 1;
  const quietSince = useQuietSince(active && !waits && !writes && !groups[lastAt]?.steps.some(isRunning), groups[lastAt]);
  const at = nowAt(groups[lastAt], active && !waits ? now : undefined, quietSince);
  const elapsed = active && startedAt !== undefined && !waits ? now - startedAt : 0;
  // In its first second the head itself says that it thinks.
  const thinks = active && !waits && note === undefined && elapsed >= 1000 ? at.thinks : undefined;

  // A line opened where it stands stays there, whatever comes after it, until it is closed.
  const ids = useMemo(() => [LIVE_THOUGHT, ...groups.flatMap((group) => group.steps.flatMap(lineIds))], [groups]);
  const openLines = useOpenLines(scopeKey, ids);
  const isOpenLine = (step: ProcessStep) => lineIds(step).some((id) => openLines.has(id));
  const toggleLine = (step: ProcessStep) => {
    if (isOpenLine(step)) openLines.close(lineIds(step));
    else openLines.open(lineIds(step)[0]!);
  };
  // So does a thought that was open while it was thought: by the step it led to. It may also have come to nothing.
  const liveThought = useRef("");
  if (thinks?.text) liveThought.current = thinks.text;
  const isPaused = active && (waits || note !== undefined);
  const thoughtIsOver = openLines.has(LIVE_THOUGHT) && !thinks && !isPaused;
  useLayoutEffect(() => {
    if (!thoughtIsOver) return;
    openLines.close([LIVE_THOUGHT]);
    const line = thoughtLine(groups, liveThought.current);
    if (line) openLines.open(line);
  }, [thoughtIsOver, groups, openLines]);

  const placed = groups.map((group, i): Placed => {
    const isLast = i === lastAt;
    const on = isLast ? at : nowAt(group);
    const current = standing[i]!.line && !(isLast && (waits || note !== undefined)) ? on.step : undefined;
    // What is being thought is said by the line of what it is on, and goes to the step it leads to.
    const steps = isLast && active && group.steps.at(-1)?.kind === "thinking" ? group.steps.slice(0, -1) : group.steps;
    const stands = (step: ProcessStep) => step === current || isOpenLine(step);
    const items = workItems(steps, stands);
    return {
      group,
      items,
      current,
      stands,
      isShown: standing[i]!.words || current !== undefined || steps.some(isOpenLine) || (isLast && (thinks !== undefined || (active && note !== undefined))),
    };
  });
  const hides = placed.some(({ items, stands, isShown }) => !isShown || items.some((item) => item.kind === "run" || !stands(item.step)));
  const isOpen = open && hides && hasHead;
  const [everOpened, setEverOpened] = useState(isOpen);
  if (isOpen && !everOpened) setEverOpened(true);

  const all = useMemo(() => groups.flatMap((group) => group.steps), [groups]);
  const triggers = useMemo(() => all.flatMap((step) => (step.kind === "trigger" ? [step.trigger] : [])), [all]);
  const lines = turnLines(triggers);
  const reports = useMemo(() => triggers.flatMap((trigger) => trigger.cards ?? []), [triggers]);
  const label = active
    ? (activeLabel ?? (elapsed >= 1000 ? t("chat.workingFor", { duration: formatTurnDuration(elapsed, language()) }) : t("chat.working")))
    : settledLabel(all, durationMs, t);

  const of: LineOf = { client, scopeKey };
  const lastKey = segments.at(-1)?.key;
  const lastWords = segments.findLast((seg) => seg.kind === "text")?.key;
  const shownCards = (from: number, to: number) =>
    cards.filter((card) => card.at >= from && card.at <= to).map((card) => <Fragment key={card.key}>{card.node}</Fragment>);

  // What does not show goes into the head together, up to what does.
  const parts: ReactNode[] = [];
  let hidden: Placed[] = [];
  let hasAbove = false;
  const fold = (isEnd: boolean) => {
    if (hidden.length === 0) return;
    parts.push(
      <Earlier key={`earlier-${hidden[0]!.group.key}`} open={isOpen} follows={underHead !== undefined} endsWork={isEnd}>
        {everOpened && hidden.map(({ group }) => <Group key={group.key} {...of} group={group} isLive={active} only={all} />)}
      </Earlier>,
    );
    hidden = [];
  };
  for (const [i, place] of placed.entries()) {
    const { group, items, current, stands, isShown } = place;
    const between = shownCards(i === 0 ? 0 : placed[i - 1]!.group.at + 1, group.at);
    if (between.length > 0) {
      fold(false);
      parts.push(...between);
      hasAbove = false;
    }
    if (!isShown) {
      hidden.push(place);
      continue;
    }
    fold(!underHead);
    const isLast = i === lastAt;
    // What it says in place of a step.
    const says =
      isLast && note !== undefined
        ? { text: note, isNow: true }
        : isLast && thinks
          ? {
              // With nothing said or done yet the head counts the same seconds.
              text:
                now - thinks.since >= 1000 && (group.words || group.steps.some(isTool))
                  ? t("chat.step.thinkingFor", { duration: formatTurnDuration(now - thinks.since, language()) })
                  : t("chat.step.thinking"),
              isNow: true,
              open: openLines.has(LIVE_THOUGHT),
              onToggle: thinks.text ? () => (openLines.has(LIVE_THOUGHT) ? openLines.close([LIVE_THOUGHT]) : openLines.open(LIVE_THOUGHT)) : undefined,
              children: <ThoughtText text={thinks.text} client={client} xstyle={styles.thought} />,
            }
          : undefined;
    let lineAt = 0;
    parts.push(
      <div key={group.key} {...stylex.props(styles.shown, hasAbove && styles.shownNext)}>
        {group.words && (
          <Said
            words={group.words}
            client={client}
            streaming={streaming && group.words.key === lastWords}
            isAnswer={group.words.key === lastWords && (!atWork || lastKey === lastWords)}
          />
        )}
        {(items.length > 0 || says) && (
          <div {...stylex.props(group.words && styles.steps, styles.stepsIn)}>
            {[...items, ...(says ? [says] : [])].map((item) => {
              // In one list with the steps: it is the same line.
              if ("text" in item) return <StepLine key={`line-${lineAt}`} {...of} says={item} />;
              if (item.kind === "run" || !stands(item.step)) {
                return (
                  <Fold key={`in-${item.kind === "run" ? item.key : item.step.key}`} open={isOpen}>
                    {everOpened && <Item {...of} item={item} isLive={active} only={all} />}
                  </Fold>
                );
              }
              const { step } = item;
              return (
                // By its place, not by its step: what the turn is on changes its words, and keeps the focus.
                <StepLine
                  key={`line-${lineAt++}`}
                  {...of}
                  step={step}
                  isNow={active && step === current}
                  now={active && step === current ? now : undefined}
                  others={isLast && step === current && !isOpen ? at.others.length : 0}
                  showsImages={isOpen || isOpenLine(step)}
                  open={isOpenLine(step)}
                  onToggle={() => toggleLine(step)}
                />
              );
            })}
          </div>
        )}
      </div>,
    );
    hasAbove = true;
  }
  fold(!underHead);
  parts.push(...shownCards(placed.length > 0 ? placed.at(-1)!.group.at + 1 : 0, Number.POSITIVE_INFINITY));

  const facts = [triggerWords(lines, t, { outcome: unanswered }), label, broken];
  return (
    <div {...stylex.props(styles.root)} data-active={active || undefined}>
      {/* None where there is nothing to say: all it did was to look up a tool, in no time. */}
      {hasHead && facts.some(Boolean) && (
        <TurnHead
          facts={facts}
          active={active}
          failed={!active && unanswered && anyFailed(lines)}
          open={isOpen}
          opensUp={underHead !== undefined}
          onToggle={hides ? () => onOpenChange(!isOpen) : undefined}
        />
      )}
      {/* The agent is told that they are seen here. While it works, its steps name what came back without its report. */}
      {reports.length > 0 && <ReportPictures client={client} cards={reports} hidden={isOpen && !active} onShowAll={() => onOpenChange(true)} />}
      {parts}
    </div>
  );
}

interface Placed {
  readonly group: WorkGroup;
  readonly items: readonly WorkItem[];
  /** The step its line says. */
  readonly current?: ProcessStep;
  /** Whether a step of it has its line also while the head is closed. */
  readonly stands: (step: ProcessStep) => boolean;
  readonly isShown: boolean;
}

/** The time, each second while it is counted. */
function useNow(counts: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!counts) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [counts]);
  return now;
}

/** Since when the turn `mayBeQuiet` has: while it does, it began with what it has done by now. */
function useQuietSince(mayBeQuiet: boolean, group: WorkGroup | undefined): number | undefined {
  // Of a group without words or steps the head tells all there is.
  const doing = mayBeQuiet && group ? `${group.key}:${group.steps.length}` : undefined;
  const [quiet, setQuiet] = useState<{ readonly doing: string; readonly since: number }>();
  useEffect(() => setQuiet(doing === undefined ? undefined : { doing, since: Date.now() }), [doing]);
  return quiet?.doing === doing ? quiet?.since : undefined;
}

/** What the agent said, the same wherever it stands: over its steps, and as the answer. */
const Said = memo(function Said({
  words,
  client,
  streaming = false,
  isAnswer = false,
}: Pick<LineOf, "client"> & { words: Words; streaming?: boolean; isAnswer?: boolean }) {
  return (
    <Markdown client={client} files={words.files} streaming={streaming} reply finalAnswer={isAnswer}>
      {words.text}
    </Markdown>
  );
});

/** One of the lines the head opens on. `only`: all that the turn did. */
function Item({ item, isLive, only, ...of }: LineOf & { item: WorkItem; isLive: boolean; only: readonly ProcessStep[] }) {
  if (item.kind === "run") return <RunLine {...of} steps={item.steps} />;
  const { step } = item;
  // One more click for what there is nothing beside: the thought of a turn that only thought, and over, what came back.
  if (!isLive && step.kind === "thinking" && only.every(({ kind }) => kind === "thinking" || kind === "trigger")) {
    return <ThoughtText text={step.text.trim()} client={of.client} xstyle={styles.thought} />;
  }
  if (!isLive && step.kind === "trigger") {
    const { cards, body, details } = step.trigger;
    if (cards) return <RunReports client={of.client} cards={cards} stateKey={step.key} />;
    if (only.length === 1) return <TriggerDetailContent body={body} details={details} client={of.client} />;
  }
  return <OwnStepLine {...of} step={step} />;
}

const Group = memo(function Group({ group, isLive, only, ...of }: LineOf & { group: WorkGroup; isLive: boolean; only: readonly ProcessStep[] }) {
  const items = workItems(group.steps);
  return (
    <div>
      {group.words && <Said words={group.words} client={of.client} />}
      {items.length > 0 && (
        <div {...stylex.props(group.words && styles.steps, styles.stepsIn)}>
          {items.map((item) => (
            <Item key={item.kind === "run" ? item.key : item.step.key} {...of} item={item} isLive={isLive} only={only} />
          ))}
        </div>
      )}
    </div>
  );
});

const isAtEnd = (el: HTMLElement) => el.scrollHeight - el.clientHeight - el.scrollTop < 24;

/**
 * What the head opens on, at a height of its own and scrolling in it, so that the head stays in reach. At work (`follows`)
 * it is at its end, beside what the turn is on; over, it opens from its top.
 */
function Earlier({ open, follows, endsWork, children }: { open: boolean; follows: boolean; endsWork: boolean; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const sticks = useRef(follows);
  const [fade, setFade] = useState({ top: false, bottom: false });
  const place = () => {
    const el = box.current;
    if (!el) return;
    if (follows && sticks.current) el.scrollTop = el.scrollHeight;
    else sticks.current = isAtEnd(el);
    const top = el.scrollTop > 1;
    const bottom = el.scrollHeight - el.clientHeight - el.scrollTop > 1;
    setFade((prev) => (prev.top === top && prev.bottom === bottom ? prev : { top, bottom }));
  };
  const placeRef = useRef(place);
  placeRef.current = place;
  // While it closes it keeps its place.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only as it opens
  useLayoutEffect(() => {
    if (!open || !box.current) return;
    sticks.current = follows;
    if (!follows) box.current.scrollTop = 0;
    placeRef.current();
  }, [open]);
  // Before each frame is drawn: what is said next, a line that opens, words that wrap again.
  useLayoutEffect(() => {
    const sizes = new ResizeObserver(() => placeRef.current());
    sizes.observe(box.current!);
    sizes.observe(content.current!);
    return () => sizes.disconnect();
  }, []);
  const onScroll = () => {
    sticks.current = isAtEnd(box.current!);
    placeRef.current();
  };
  // What a person opens in it grows down from where they pressed: it does not go to its end then.
  const onClick = (event: MouseEvent) => {
    if ((event.target as Element).closest("button")) sticks.current = false;
  };
  return (
    <Fold open={open}>
      <div
        ref={box}
        data-turn-steps=""
        onScroll={onScroll}
        onClickCapture={onClick}
        {...stylex.props(styles.earlier, endsWork && styles.earlierEnd, styles.fades(fade.top, fade.bottom))}
      >
        <div ref={content} {...stylex.props(styles.groups)}>
          {children}
        </div>
      </div>
    </Fold>
  );
}

const pulse = stylex.keyframes({
  "0%, 100%": { opacity: 1 },
  "50%": { opacity: 0.2 },
});

const styles = stylex.create({
  root: { display: "flex", flexDirection: "column" },
  head: {
    display: "inline-flex",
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
    width: 13,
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
  earlier: {
    // Outside of what scrolls, so that it is the same wherever that is.
    marginTop: 6,
    marginBottom: 6,
    maxHeight: "min(400px, 50vh)",
    overflowY: "auto",
    scrollbarWidth: "none",
    overflowAnchor: "none",
  },
  // About twice that before the answer: the work ends there.
  earlierEnd: { marginBottom: 20 },
  // The fades grow and shrink (registered lengths in base.css) instead of switching on and off.
  fades: (top: boolean, bottom: boolean) => ({
    "--gooko-fade-top": top ? "20px" : "0px",
    "--gooko-fade-bottom": bottom ? "20px" : "0px",
    maskImage: "linear-gradient(to bottom, transparent 0, black var(--gooko-fade-top), black calc(100% - var(--gooko-fade-bottom)), transparent 100%)",
    transitionProperty: "--gooko-fade-top, --gooko-fade-bottom",
    transitionDuration: motion.panel,
    transitionTimingFunction: layout.ease,
  }),
  // Two things said are 12 apart, here and where they show.
  groups: { display: "flex", flexDirection: "column", gap: 12 },
  shown: { paddingTop: 6 },
  shownNext: { paddingTop: 12 },
  steps: { paddingTop: 2 },
  // By its place alone: no line down the side, no mark.
  stepsIn: { paddingLeft: 16 },
  thought: { paddingInline: 0, lineHeight: lineHeight.body },
});
