// PROTOTYPE (branch desktop-steps-hierarchy): how a turn works, in three layers that look the same wherever they stand.
//   1. the head: what state the turn is in and for how long; it opens the rest
//   2. what the agent said: at the edge of the reply, in ink
//   3. its steps: set in and muted; the one it is on is in ink
// Closed, there is the latest thing said and the step it is on, whose line changes its words in place.
//   A: open, every step.  B: closed, the last three steps.  C: open, each group's steps are one line that opens.
import * as stylex from "@stylexjs/stylex";
import { createContext, type ReactNode, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FactPause, Facts } from "@/components/ui/Facts";
import { Fold, FoldChevron } from "@/components/ui/Fold";
import { turnHeadMarker } from "@/theme/markers.stylex";
import { colors, controlHeight, focusRing, fontSize, layout, lineHeight, motion } from "@/theme/tokens.stylex";
import type { GookoClient } from "../client.ts";
import { language, useT } from "../i18n.ts";
import type { ProcessStep, TurnSegment } from "../turnAssembly.ts";
import { formatTurnDuration } from "../turnFolding.ts";
import { usePersistedOpen } from "../views/conversation/expandState.tsx";
import { ToolImageStrip } from "../views/conversation/ToolImageStrip.tsx";
import { triggerWords, turnLines } from "../views/conversation/triggerWords.ts";
import { Markdown } from "./Markdown.tsx";
import { labelText, listedTarget, riskText, stepPlaces, stepText } from "./stepWords.ts";
import { OrganizedRow, PIXEL_DELAYS, StepNamesContext, settledStepsLabel, ThoughtText, ToolRowDetail, TriggerRow, thoughtLabel } from "./TurnProcess.tsx";
import { turnProcessStyles } from "./turnProcess.styles.ts";
import { integrationWords, isRunning, nowAt, type ToolStep, tallyWords, type WorkGroup, type WorkRow, workGroups } from "./turnWorkModel.ts";

export type StepsVariant = "a" | "b" | "c";
/** Which of them the conversation shows; none: as it is today. */
export const StepsVariantContext = createContext<StepsVariant | undefined>(undefined);

/** The steps that show while it is closed. */
const RECENT: Readonly<Record<StepsVariant, number>> = { a: 1, b: 3, c: 1 };
/** An open list is as high as this, then scrolls; what shows closed has this much more room at least. */
const WINDOW = 400;
const WINDOW_OVER_WORDS = 216;
/** The head, and what the conversation leaves free at its top and foot. */
const ROOM_AROUND = 120;
/** A line of work with its room. */
const LINE = 26;
/** From here on a running step says for how long: whether it is stuck is the second thing one looks for. */
const LONG_STEP_MS = 10_000;
const NO_KEYS: ReadonlySet<string> = new Set();
const PANEL_MS = Number.parseInt(motion.panel, 10);

type Words = Extract<TurnSegment, { kind: "text" }>;

export function TurnWork({
  variant,
  segments,
  client,
  scopeKey,
  active,
  shows,
  underHead,
  writes,
  activeLabel,
  note,
  startedAt,
  durationMs,
  broken,
  open,
  onOpenChange,
}: {
  variant: StepsVariant;
  /** All of the turn but the answer it ended on. */
  segments: readonly TurnSegment[];
  client: GookoClient;
  scopeKey?: string;
  /** It is at work. */
  active: boolean;
  /** Closed, its latest words and step show: at work, and where it broke off. */
  shows: boolean;
  /** What was said before the latest: only in the open list. */
  underHead: ReadonlySet<string>;
  /** Words are being written at its end. */
  writes: boolean;
  /** What the head says in place of the time: it waits for its person. */
  activeLabel?: string;
  /** What the line of the step says instead: which retry it is. */
  note?: string;
  startedAt?: number;
  durationMs?: number;
  broken?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT();
  const groups = useMemo(() => workGroups(segments), [segments]);
  const steps = useMemo(() => segments.flatMap((seg): readonly ProcessStep[] => (seg.kind === "process" ? seg.steps : [])), [segments]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  // A step opened while the turn is closed stays where it is, whatever comes after it.
  const [openRows, setOpenRows] = useState(NO_KEYS);
  const toggleRow = (key: string) =>
    setOpenRows((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const expandable = groups.some((group) => group.rows.length > 0);
  const isOpen = open && expandable;
  const [everOpened, setEverOpened] = useState(isOpen);
  if (isOpen && !everOpened) setEverOpened(true);

  const lastAt = groups.length - 1;
  const stays = (group: WorkGroup, at: number) =>
    shows && (at === lastAt || (group.words !== undefined && !underHead.has(group.words.key)) || group.rows.some((row) => openRows.has(row.key)));
  const firstShown = groups.findIndex(stays);
  const earlier = firstShown < 0 ? groups : groups.slice(0, firstShown);
  const shown = firstShown < 0 ? [] : groups.slice(firstShown);

  const waits = activeLabel !== undefined;
  const at = nowAt(groups[lastAt], active ? now : 0);
  const thinksNow = active && !waits && !note ? at.thinks : undefined;
  const triggers = useMemo(() => turnLines(steps.flatMap((step) => (step.kind === "trigger" ? [step.trigger] : []))), [steps]);

  const elapsed = active && startedAt !== undefined && !waits ? now - startedAt : 0;
  const label = active
    ? (activeLabel ?? (elapsed >= 1000 ? t("chat.workingFor", { duration: formatTurnDuration(elapsed, language()) }) : t("chat.working")))
    : settledStepsLabel(steps, durationMs, t);

  // The head says already that it thinks, in the first second.
  const thinks = label === t("chat.step.thinking") ? undefined : thinksNow;

  const list = useOpenList(isOpen, shows);
  const row = { client, scopeKey, openRows, toggleRow };

  return (
    <div {...stylex.props(styles.root)} data-active={active || undefined} data-steps={variant}>
      <button
        type="button"
        {...stylex.props(turnProcessStyles.head, !expandable && turnProcessStyles.headStatic, turnHeadMarker)}
        aria-expanded={expandable ? isOpen : undefined}
        // At work it opens upwards: the step it is on stays where it is (Conversation.tsx, handleToggleClick).
        data-opens-up={shows ? "" : undefined}
        disabled={!expandable}
        onClick={() => onOpenChange(!isOpen)}
      >
        {active && (
          <span {...stylex.props(turnProcessStyles.thinkingMark)} aria-hidden="true">
            {PIXEL_DELAYS.map((delay, i) => (
              <i key={i} {...stylex.props(turnProcessStyles.thinkingPixel, turnProcessStyles.thinkingPixelDelay(delay))} />
            ))}
          </span>
        )}
        <span {...stylex.props(turnProcessStyles.label, active && turnProcessStyles.labelActive)}>
          <Facts of={[triggerWords(triggers, t), label, broken]} />
        </span>
        <FoldChevron open={isOpen} xstyle={[turnProcessStyles.chevron, !expandable && turnProcessStyles.chevronHidden]} />
      </button>
      <div
        ref={list.box}
        onScroll={list.onScroll}
        {...stylex.props(styles.list, shown.length === 0 && styles.listNone, list.capped && styles.listCapped(list.cap, list.fade.top, list.fade.bottom))}
      >
        <div ref={list.content}>
          <Fold open={isOpen} data-folds="">
            {everOpened && earlier.length > 0 && (
              <div {...stylex.props(styles.earlier, shown.length === 0 && styles.earlierAlone)}>
                {earlier.map((group) => (
                  <Group key={group.key} {...row} group={group} asOne={variant === "c"} />
                ))}
              </div>
            )}
          </Fold>
          <div data-kept="" {...stylex.props(styles.shown)}>
            {shown.map((group, i) => {
              const isLast = firstShown + i === lastAt;
              const rows = isLast ? at.rows : group.rows;
              const running = rows.findLastIndex(isRunning);
              const current = !isLast ? undefined : thinks || note ? undefined : rows[running >= 0 ? running : rows.length - 1];
              // What a thought that has lasted takes of the lines is its own.
              const recent = isLast && !waits ? RECENT[variant] - (thinks || note ? 1 : 0) : 0;
              const showsClosed = (r: WorkRow, n: number) => openRows.has(r.key) || (recent > 0 && (recent === 1 ? r === current : n >= rows.length - recent));
              const folded = rows.filter((r, n) => !showsClosed(r, n));
              const others = recent === 1 && !isOpen ? rows.filter((r) => r !== current && isRunning(r)).length : 0;
              return (
                <div key={group.key}>
                  {group.words && <Said words={group.words} client={client} streaming={active && isLast && writes} />}
                  <div {...stylex.props(styles.steps)}>
                    <Fold open={isOpen} data-folds="">
                      {everOpened && <Rows {...row} rows={folded} asOne={variant === "c"} groupKey={group.key} isNow={active ? isRunning : undefined} />}
                    </Fold>
                    {/* As high from its first step on as it gets: no step that comes or goes moves anything. */}
                    {(isLast && active && !waits) || rows.length > folded.length ? (
                      <div {...stylex.props(isLast && active && !waits && styles.now(RECENT[variant] * LINE))}>
                        {rows
                          .filter((r, n) => showsClosed(r, n))
                          .map((r) => (
                            <StepRow
                              key={r.key}
                              {...row}
                              row={r}
                              isNow={active && (r === current || isRunning(r))}
                              latestOnly={!isOpen}
                              others={r === current ? others : 0}
                              now={now}
                            />
                          ))}
                        {note ? (
                          <Line text={note} isNow />
                        ) : thinks ? (
                          <Line
                            // With nothing done yet the head counts the same seconds.
                            text={
                              rows.length > 0
                                ? t("chat.step.thinkingFor", { duration: formatTurnDuration(now - thinks.since, language()) })
                                : t("chat.step.thinking")
                            }
                            isNow
                            open={openRows.has(thinks.key)}
                            onToggle={thinks.text ? () => toggleRow(thinks.key) : undefined}
                          >
                            <ThoughtText text={thinks.text} client={client} xstyle={styles.thought} />
                          </Line>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

interface RowProps {
  readonly client: GookoClient;
  readonly scopeKey?: string;
  readonly openRows: ReadonlySet<string>;
  readonly toggleRow: (key: string) => void;
}

/** What the agent said, the same wherever it stands: over its steps, and where the reply will be. */
function Said({ words, client, streaming = false }: { words: Words; client: GookoClient; streaming?: boolean }) {
  return (
    <div {...stylex.props(styles.said)}>
      <Markdown client={client} files={words.files} streaming={streaming} reply>
        {words.text}
      </Markdown>
    </div>
  );
}

function Group({ group, asOne, ...row }: RowProps & { group: WorkGroup; asOne: boolean }) {
  return (
    <div>
      {group.words && <Said words={group.words} client={row.client} />}
      {group.rows.length > 0 && (
        <div {...stylex.props(styles.steps)}>
          <Rows {...row} rows={group.rows} asOne={asOne} groupKey={group.key} />
        </div>
      )}
    </div>
  );
}

/** A group's steps, each its line, or (`asOne`) all of them one line that opens. */
function Rows({
  rows,
  asOne,
  groupKey,
  isNow,
  ...row
}: RowProps & { rows: readonly WorkRow[]; asOne: boolean; groupKey: string; isNow?: (row: WorkRow) => boolean }) {
  const t = useT();
  const [open, setOpen] = usePersistedOpen(row.scopeKey ? `${row.scopeKey}:group:${groupKey}` : undefined);
  const lines = rows.map((r) => <StepRow key={r.key} {...row} row={r} isNow={isNow?.(r)} />);
  if (!asOne || rows.length < 2) return <>{lines}</>;
  const all = new Set(rows.flatMap((r) => r.steps.flatMap((step) => (step.kind === "tool" ? (step.label.risks ?? []) : []))));
  const risks = riskText(t, { verb: "say", risks: [...all] });
  return (
    // What one of them deletes or pushes is said here too: a count must not hide it.
    <Line text={tallyWords(rows, language().startsWith("zh"))} risks={risks} open={open} onToggle={() => setOpen(!open)}>
      <div {...stylex.props(styles.nested)}>{lines}</div>
    </Line>
  );
}

function StepRow({
  row,
  isNow = false,
  latestOnly = false,
  others = 0,
  now,
  client,
  scopeKey,
  openRows,
  toggleRow,
}: RowProps & { row: WorkRow; isNow?: boolean; latestOnly?: boolean; others?: number; now?: number }) {
  const t = useT();
  const names = useContext(StepNamesContext);
  const first = row.steps[0]!;
  const open = openRows.has(row.key);
  const onToggle = () => toggleRow(row.key);
  if (first.kind === "trigger") return <TriggerRow step={first} client={client} scopeKey={scopeKey} />;
  if (first.kind === "organized") return <OrganizedRow step={first} client={client} scopeKey={scopeKey} />;
  if (first.kind === "narration") return null;
  if (first.kind === "thinking")
    return (
      <Line text={thoughtLabel(t, first.duration)} open={open} onToggle={onToggle}>
        <ThoughtText text={first.text.trim()} client={client} xstyle={styles.thought} />
      </Line>
    );
  const tools = row.steps as readonly ToolStep[];
  const running = isRunning(row);
  const zh = language().startsWith("zh");
  const wordsOf = (step: ToolStep) => integrationWords(step, zh) ?? (labelText(t, step.label, step.status === "running", names) || step.name);
  const labels = tools.map((step) => step.label);
  const targets = [...new Set(labels.map((label) => listedTarget(t, label)).filter(Boolean))];
  const latest = tools.at(-1)!;
  const text =
    tools.length === 1 || latestOnly ? wordsOf(latest) : stepText(t, labels[0]!.verb, targets.join(t("common.listJoin")), running, stepPlaces(t, labels));
  const images = tools.flatMap((tool) => tool.images ?? []);
  const took = running && now !== undefined && latest.startedAt !== undefined ? now - latest.startedAt : 0;
  return (
    <>
      <Line
        text={text}
        isNow={isNow}
        risks={tools.length === 1 ? riskText(t, latest.label) : undefined}
        facts={[
          others > 0 && (zh ? `另有 ${others} 步同时进行` : `${others} more at once`),
          latest.waitsForRoom && t("chat.step.waitsForRoom"),
          latest.status === "error" && latest.interrupted && t("chat.step.interrupted"),
          took >= LONG_STEP_MS && formatTurnDuration(took, language()),
        ]}
        open={open}
        onToggle={onToggle}
      >
        {tools.length === 1 ? (
          <ToolRowDetail step={latest} client={client} scopeKey={scopeKey} />
        ) : (
          <div {...stylex.props(styles.nested)}>
            {tools.map((step) => (
              <StepRow
                key={step.key}
                client={client}
                scopeKey={scopeKey}
                openRows={openRows}
                toggleRow={toggleRow}
                row={{ key: `${step.key}-own`, steps: [step] }}
              />
            ))}
          </div>
        )}
      </Line>
      {images.length > 0 && !latestOnly && <ToolImageStrip images={images} client={client} xstyle={styles.images} />}
    </>
  );
}

/** One line of work, as high whatever it says. */
function Line({
  text,
  isNow,
  risks,
  facts = [],
  open = false,
  onToggle,
  children,
}: {
  text: string;
  isNow?: boolean;
  risks?: string;
  facts?: readonly (string | false | undefined)[];
  open?: boolean;
  onToggle?: () => void;
  children?: ReactNode;
}) {
  return (
    <div {...stylex.props(styles.lineBox)}>
      <button
        type="button"
        data-selectable=""
        data-step-line=""
        {...stylex.props(styles.line, isNow && styles.lineNow, turnHeadMarker)}
        aria-expanded={onToggle ? open : undefined}
        disabled={!onToggle}
        onClick={onToggle}
      >
        <span {...stylex.props(styles.lineText)}>{text}</span>
        {risks && (
          <span {...stylex.props(turnProcessStyles.rowRisks)} data-full-text={risks}>
            <FactPause />
            {risks}
          </span>
        )}
        {facts
          .filter((fact) => fact)
          .map((fact) => (
            <span key={fact || ""} {...stylex.props(styles.fact)}>
              <FactPause />
              {fact}
            </span>
          ))}
        <FoldChevron open={open} xstyle={[turnProcessStyles.rowChevron, !onToggle && turnProcessStyles.chevronHidden]} />
      </button>
      {open && children}
    </div>
  );
}

/**
 * The box of the list: it opens to a fixed height and scrolls inside it. At work it is at its end, so what shows closed
 * stays at its foot while the rest opens over it; over, it opens from its top.
 */
function useOpenList(open: boolean, endsNow: boolean) {
  const box = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const sticks = useRef(true);
  const wasOpen = useRef(open);
  const [moves, setMoves] = useState(false);
  const [cap, setCap] = useState(WINDOW);
  const [fade, setFade] = useState({ top: false, bottom: false });
  const capped = open || moves;

  const place = () => {
    const el = box.current;
    if (!el) return;
    if (endsNow && sticks.current) el.scrollTop = el.scrollHeight;
    const top = el.scrollTop > 1;
    const bottom = el.scrollHeight - el.clientHeight - el.scrollTop > 1;
    setFade((prev) => (prev.top === top && prev.bottom === bottom ? prev : { top, bottom }));
  };
  const placeRef = useRef(place);
  placeRef.current = place;

  // biome-ignore lint/correctness/useExhaustiveDependencies: only as it opens or closes
  useLayoutEffect(() => {
    const el = box.current;
    const inner = content.current;
    if (!el || !inner || wasOpen.current === open) return;
    wasOpen.current = open;
    sticks.current = true;
    const folds = [...inner.querySelectorAll<HTMLElement>("[data-folds]")];
    const kept = inner.querySelector<HTMLElement>("[data-kept]")?.offsetHeight ?? 0;
    // Never so high that its head leaves the top of the conversation.
    const view = (el.closest("[data-chat-scroll]")?.clientHeight ?? Number.POSITIVE_INFINITY) - ROOM_AROUND;
    const room = Math.max(kept + 52, Math.min(view, Math.max(WINDOW, kept + WINDOW_OVER_WORDS)));
    const from = el.offsetHeight;
    const closed = inner.offsetHeight - folds.reduce((sum, fold) => sum + fold.offsetHeight, 0);
    const to = open ? Math.min(room, closed + folds.reduce((sum, fold) => sum + (fold.firstElementChild?.scrollHeight ?? 0), 0)) : closed;
    setCap(room);
    if (!open && !endsNow) sticks.current = false;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches || Math.abs(to - from) < 1) return;
    setMoves(true);
    const move = el.animate([{ height: `${from}px` }, { height: `${to}px` }], {
      duration: PANEL_MS,
      easing: getComputedStyle(el).getPropertyValue("--gooko-ease").trim() || "ease",
    });
    const end = () => setMoves(false);
    move.onfinish = end;
    move.oncancel = end;
  }, [open]);

  // Before each frame is drawn: what opens, a step that comes, words that wrap again.
  useLayoutEffect(() => {
    const el = box.current;
    const inner = content.current;
    if (!el || !inner) return;
    const sizes = new ResizeObserver(() => placeRef.current());
    sizes.observe(el);
    sizes.observe(inner);
    return () => sizes.disconnect();
  }, []);

  const onScroll = () => {
    const el = box.current;
    if (!el || moves) return;
    sticks.current = el.scrollHeight - el.clientHeight - el.scrollTop < 24;
    placeRef.current();
  };
  return { box, content, capped, cap, fade, onScroll };
}

const styles = stylex.create({
  root: { display: "flex", flexDirection: "column" },
  // Its room to the head is outside of what scrolls: what fades at its top never touches the head.
  list: { minWidth: 0, marginTop: 6 },
  listNone: { marginTop: 0 },
  listCapped: (height: number, top: boolean, bottom: boolean) => ({
    maxHeight: height,
    overflowY: "auto",
    scrollbarWidth: "none",
    overflowAnchor: "none",
    "--gooko-fade-top": top ? "20px" : "0px",
    "--gooko-fade-bottom": bottom ? "20px" : "0px",
    maskImage: "linear-gradient(to bottom, transparent 0, black var(--gooko-fade-top), black calc(100% - var(--gooko-fade-bottom)), transparent 100%)",
    transitionProperty: "--gooko-fade-top, --gooko-fade-bottom",
    transitionDuration: motion.panel,
    transitionTimingFunction: layout.ease,
  }),
  // The room between two groups is one step; from words to their steps it is less.
  earlier: { display: "flex", flexDirection: "column", gap: 12, paddingBottom: 12 },
  // Before the reply, twice the room between two groups (with the gap of the turn): the work ends there.
  earlierAlone: { paddingTop: 6, paddingBottom: 20 },
  shown: { display: "flex", flexDirection: "column", gap: 12 },
  said: { color: colors.ink },
  // By its place alone: no line down the side, no mark.
  steps: { paddingLeft: 16, paddingTop: 2 },
  now: (height: number) => ({ minHeight: height }),
  nested: { paddingLeft: 16 },
  lineBox: { marginBottom: 2 },
  line: {
    outlineOffset: focusRing.inside,
    display: "flex",
    alignItems: "baseline",
    gap: 4,
    maxWidth: "100%",
    height: controlHeight.sm,
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    textAlign: "left",
    fontSize: fontSize.body,
    lineHeight: controlHeight.sm,
    fontVariantNumeric: "tabular-nums",
    color: { default: colors.muted, ":hover": colors.ink },
  },
  lineNow: { color: colors.ink },
  lineText: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  fact: { flexShrink: 0, marginInlineStart: 8, whiteSpace: "nowrap", color: colors.muted },
  thought: { paddingInline: 0, lineHeight: lineHeight.body },
  images: { paddingBlock: 4 },
});
