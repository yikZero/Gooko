// A line of a turn's steps: one step, or several as how many there were. As high whatever it says; what it opens on is
// under it. TurnWork.tsx says where it stands.
import * as stylex from "@stylexjs/stylex";
import { createContext, memo, type ReactNode, useContext } from "react";
import { FactPause } from "@/components/ui/Facts";
import { FoldChevron } from "@/components/ui/Fold";
import { turnHeadMarker } from "@/theme/markers.stylex";
import { colors, controlHeight, focusRing, fontSize, lineHeight, motion } from "@/theme/tokens.stylex";
import type { ToolStep as StepLabel } from "../../../../src/shared/tool-step.ts";
import type { GookoClient } from "../client.ts";
import { useClock } from "../clock.ts";
import { language, type Translate, useT } from "../i18n.ts";
import { tallyWords } from "../stepsTally.ts";
import type { ProcessStep } from "../turnAssembly.ts";
import { formatTurnDuration } from "../turnFolding.ts";
import { isTool, type NowLine } from "../turnWork.ts";
import { usePersistedOpen } from "../views/conversation/expandState.tsx";
import { RunReports } from "../views/conversation/RunResultCards.tsx";
import { TriggerDetailContent } from "../views/conversation/systemTriggers.tsx";
import { ToolImageStrip } from "../views/conversation/ToolImageStrip.tsx";
import { triggerWords } from "../views/conversation/triggerWords.ts";
import { scopedPersistKey, ThoughtText, ToolRowDetail, thoughtLabel } from "./StepDetail.tsx";
import { labelText, notedRiskText, runRiskText, type StepNames } from "./stepWords.ts";

/** The names the app knows for the ids tools are given (sessions, assistants, projects), for the lines' words. */
export const StepNamesContext = createContext<StepNames>({});

/** From here on a running step says for how long: whether it is stuck is the second thing one looks for. */
const LONG_STEP_MS = 10_000;

/** Whose lines they are. */
export interface LineOf {
  readonly client: GookoClient;
  /** What its open lines are remembered under. */
  readonly scopeKey?: string;
}

/** What a line says. */
export interface LineWords {
  readonly text: string;
  /** What it does that its words must not hide: whole, and as dark as text, where the words before it are cut. */
  readonly risks?: string;
  readonly facts?: readonly (string | false | undefined)[];
  /** When it ran, shown while the line is hovered or has the focus (its room is kept, so nothing moves). */
  readonly time?: string;
}

export function Line({
  text,
  risks,
  facts = [],
  time,
  isNow = false,
  open = false,
  bare = false,
  staysShort = false,
  onToggle,
  children,
}: LineWords & {
  /** What the turn is on. */
  isNow?: boolean;
  open?: boolean;
  /** Only what it opens on: the line over it says what this one would. */
  bare?: boolean;
  /** What it opens keeps to a height of its own: a conversation at its bottom stays there (Conversation.tsx, handleToggleClick). */
  staysShort?: boolean;
  /** None: there is nothing to open. */
  onToggle?: () => void;
  children?: ReactNode;
}) {
  return (
    <div {...stylex.props(!bare && styles.box)}>
      {!bare && (
        <button
          type="button"
          data-selectable=""
          data-step-line=""
          data-stays-short={staysShort ? "" : undefined}
          {...stylex.props(styles.line, !onToggle && styles.lineStill, isNow && styles.lineNow, turnHeadMarker)}
          aria-expanded={onToggle ? open : undefined}
          // Not `disabled`: what the turn is on may have nothing to open for a while, and keeps the focus meanwhile.
          aria-disabled={onToggle ? undefined : true}
          onClick={onToggle}
        >
          <span {...stylex.props(styles.words)}>{text}</span>
          {risks && (
            <span {...stylex.props(styles.risks)} data-full-text={risks}>
              <FactPause />
              {risks}
            </span>
          )}
          {facts.map(
            (fact) =>
              fact && (
                <span key={fact} {...stylex.props(styles.fact)}>
                  <FactPause />
                  {fact}
                </span>
              ),
          )}
          <FoldChevron open={open} xstyle={[styles.chevron, !onToggle && styles.chevronHidden]} />
          {time && (
            <span {...stylex.props(styles.time)} aria-hidden="true">
              {time}
            </span>
          )}
        </button>
      )}
      {(open || bare) && children}
    </div>
  );
}

/** A step by its name. Where it stands says that it goes on; only English has no other word for one that does. */
const nameOf = (t: Translate, label: StepLabel, names: StepNames, isRunning = false): string =>
  labelText(t, label, isRunning && !language().startsWith("zh"), names);

/** What each line says. */
export function useLineWords(): {
  readonly ofStep: (step: ProcessStep) => LineWords;
  readonly ofSteps: (steps: readonly ProcessStep[]) => LineWords;
  /** `at`: the time on the server, for how long it has gone on. */
  readonly ofNow: (now: NowLine, at: number) => LineWords;
} {
  const t = useT();
  const clock = useClock();
  const names = useContext(StepNamesContext);
  const ofStep = (step: ProcessStep): LineWords => {
    switch (step.kind) {
      case "trigger":
        return { text: triggerWords([step.trigger.line], t, { outcome: true }) };
      case "organized":
        return { text: t("chat.memoryOrganized") };
      case "thinking":
        return { text: thoughtLabel(t, step.duration) };
      case "tool":
        return {
          text: nameOf(t, step.label, names, step.status === "running") || step.name,
          risks: notedRiskText(t, step.label),
          facts: [step.waitsForRoom && t("chat.step.waitsForRoom")],
          time: step.status === "running" || step.startedAt === undefined ? undefined : clock.time(step.startedAt),
        };
    }
  };
  return {
    ofStep,
    ofSteps: (steps) => {
      const tools = steps.filter(isTool);
      const first = tools[0];
      if (!first || steps.length === 1) return ofStep(steps[0]!);
      const tally = tallyWords(t, tools);
      const labels = tools.map((step) => step.label);
      // Nothing to count: the first by its name, and how many they are.
      const text = tally ?? (tools.length === 1 ? ofStep(first).text : `${ofStep(first).text} ${t("chat.step.ofSteps", { count: tools.length })}`);
      return { text, risks: runRiskText(t, labels, tally === undefined ? first.label : undefined) };
    },
    ofNow: (now, at) => {
      switch (now.is) {
        case "thinking":
          return { text: t("chat.step.thinking") };
        case "writing":
          return { text: now.step ? nameOf(t, now.step, names, true) : t("chat.step.preparing") };
        case "organizing":
          return { text: t(now.overflow ? "chat.organizingMemoryOverflow" : "chat.organizingMemory") };
        case "retrying":
          return { text: t("chat.retrying", { attempt: now.attempt, maxAttempts: now.of }) };
        case "step": {
          const { step, others } = now;
          const took = step.status === "running" && step.startedAt !== undefined && !step.waitsForRoom ? at - step.startedAt : 0;
          const { time: _, facts = [], ...words } = ofStep(step);
          return {
            ...words,
            facts: [others > 0 && t("chat.step.othersRunning", { count: others }), ...facts, took >= LONG_STEP_MS && formatTurnDuration(took, language())],
          };
        }
      }
    },
  };
}

/** What the line of one step opens on. */
export const StepBody = memo(function StepBody({ step, client, scopeKey }: LineOf & { step: ProcessStep }) {
  switch (step.kind) {
    case "trigger": {
      const { cards, body, details } = step.trigger;
      return cards ? <RunReports client={client} cards={cards} stateKey={step.key} /> : <TriggerDetailContent body={body} details={details} client={client} />;
    }
    case "organized":
      return <ThoughtText text={step.summary.trim()} client={client} xstyle={styles.thought} />;
    case "thinking":
      return <ThoughtText text={step.text.trim()} client={client} xstyle={styles.thought} />;
    case "tool":
      return <ToolRowDetail step={step} client={client} scopeKey={scopeKey} />;
  }
});

export const StepImages = memo(function StepImages({ step, client, scopeKey }: LineOf & { step: ProcessStep }) {
  if (!isTool(step) || !step.images?.length) return null;
  return <ToolImageStrip images={step.images} client={client} stateKey={scopedPersistKey(scopeKey, "images", step.key)} xstyle={styles.images} />;
});

/** Whether there is anything to open: a memory that was organized may have kept nothing to read. */
export const opensOn = (step: ProcessStep): boolean => step.kind !== "organized" || step.summary.trim() !== "";

/** One step in a list of them: it remembers by itself whether it is open. `bare`: the line over the list names it. */
export const StepLine = memo(function StepLine({ step, bare, ...of }: LineOf & { step: ProcessStep; bare?: boolean }) {
  const words = useLineWords();
  const [open, setOpen] = usePersistedOpen(stepKeyOf(of.scopeKey, step));
  return (
    <>
      <Line {...words.ofStep(step)} bare={bare} open={open} onToggle={opensOn(step) ? () => setOpen(!open) : undefined}>
        <StepBody {...of} step={step} />
      </Line>
      <StepImages {...of} step={step} />
    </>
  );
});

export const stepKeyOf = (scopeKey: string | undefined, step: ProcessStep | undefined) => step && scopedPersistKey(scopeKey, "step", step.key);

const styles = stylex.create({
  box: { marginBottom: 2 },
  line: {
    // What scrolls clips what is outside of it: the focus ring goes inside.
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
  lineStill: { cursor: "default", color: colors.muted },
  lineNow: { color: colors.ink },
  words: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  // Of a line that is too long the words before it are cut first.
  risks: {
    flexShrink: 0,
    maxWidth: "75%",
    marginInlineStart: 8,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: colors.ink,
  },
  fact: { flexShrink: 0, marginInlineStart: 8, whiteSpace: "nowrap", color: colors.muted },
  chevron: { alignSelf: "center", color: colors.faint },
  chevronHidden: { opacity: 0 },
  time: {
    userSelect: "none",
    flexShrink: 0,
    alignSelf: "center",
    marginLeft: 4,
    fontSize: fontSize.caption,
    lineHeight: lineHeight.caption,
    color: colors.faint,
    opacity: {
      default: 0,
      [stylex.when.ancestor(":hover", turnHeadMarker)]: 1,
      [stylex.when.ancestor(":focus-visible", turnHeadMarker)]: 1,
    },
    transitionProperty: "opacity",
    transitionDuration: motion.fast,
  },
  thought: { paddingInline: 0, lineHeight: lineHeight.body },
  images: { paddingBlock: 4 },
});
