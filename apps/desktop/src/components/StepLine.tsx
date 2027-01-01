// A line of a turn's steps: one step, or several finished ones as how many there were. As high whatever it says; what it
// opens on is under it. TurnWork.tsx says where it stands.
import * as stylex from "@stylexjs/stylex";
import { createContext, memo, type ReactNode, useContext } from "react";
import { FactPause } from "@/components/ui/Facts";
import { FoldChevron } from "@/components/ui/Fold";
import { turnHeadMarker } from "@/theme/markers.stylex";
import { colors, controlHeight, focusRing, fontSize, lineHeight, motion } from "@/theme/tokens.stylex";
import type { GookoClient } from "../client.ts";
import { useClock } from "../clock.ts";
import { language, useT } from "../i18n.ts";
import { tallyWords } from "../stepsTally.ts";
import type { ProcessStep } from "../turnAssembly.ts";
import { formatTurnDuration } from "../turnFolding.ts";
import { runRows, type ToolStep } from "../turnWork.ts";
import { usePersistedOpen } from "../views/conversation/expandState.tsx";
import { RunReports } from "../views/conversation/RunResultCards.tsx";
import { TriggerDetailContent } from "../views/conversation/systemTriggers.tsx";
import { ToolImageStrip } from "../views/conversation/ToolImageStrip.tsx";
import { triggerWords } from "../views/conversation/triggerWords.ts";
import { scopedPersistKey, ThoughtText, ToolRowDetail, thoughtLabel } from "./StepDetail.tsx";
import { labelText, listedTarget, notedRiskText, runRiskText, type StepNames, stepPlaces, stepText } from "./stepWords.ts";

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

interface LineProps {
  text: string;
  /** What the turn is on. */
  isNow?: boolean;
  /** What it does that its words must not hide: whole, and as dark as text, where the words before it are cut. */
  risks?: string;
  facts?: readonly (string | false | undefined)[];
  /** When it ran, shown while the line is hovered or has the focus (its room is kept, so nothing moves). */
  time?: string;
  open?: boolean;
  /** None: there is nothing to open. */
  onToggle?: () => void;
  children?: ReactNode;
}

function Line({ text, isNow = false, risks, facts = [], time, open = false, onToggle, children }: LineProps) {
  return (
    <div {...stylex.props(styles.box)}>
      <button
        type="button"
        data-selectable=""
        data-step-line=""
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
      {open && children}
    </div>
  );
}

/** One step, or `says` in its place: both are one line to whoever has the focus on it. `now`: of a step the turn is on,
 * which says how long it has run. */
export const StepLine = memo(function StepLine({
  step,
  says,
  isNow,
  now,
  others = 0,
  showsImages = true,
  open,
  onToggle,
  client,
  scopeKey,
}: LineOf & {
  step?: ProcessStep;
  says?: LineProps;
  isNow?: boolean;
  now?: number;
  /** How many more run at the same time and have no line here. */
  others?: number;
  showsImages?: boolean;
  open?: boolean;
  onToggle?: () => void;
}) {
  const t = useT();
  const clock = useClock();
  const names = useContext(StepNamesContext);
  if (!step) return says && <Line {...says} />;
  if (step.kind === "trigger") {
    const { line, cards, body, details } = step.trigger;
    return (
      <Line text={triggerWords([line], t)} open={open} onToggle={onToggle}>
        {cards ? <RunReports client={client} cards={cards} stateKey={step.key} /> : <TriggerDetailContent body={body} details={details} client={client} />}
      </Line>
    );
  }
  if (step.kind === "organized") {
    const summary = step.summary.trim();
    const words = step.running ? t(step.running.overflow ? "chat.organizingMemoryOverflow" : "chat.organizingMemory") : t("chat.memoryOrganized");
    return (
      <Line text={words} isNow={isNow} open={open} onToggle={summary ? onToggle : undefined}>
        <ThoughtText text={summary} client={client} xstyle={styles.thought} />
      </Line>
    );
  }
  if (step.kind === "thinking") {
    return (
      <Line text={thoughtLabel(t, step.duration)} open={open} onToggle={onToggle}>
        <ThoughtText text={step.text.trim()} client={client} xstyle={styles.thought} />
      </Line>
    );
  }
  const running = step.status === "running";
  const took = running && now !== undefined && step.startedAt !== undefined ? now - step.startedAt : 0;
  return (
    <>
      <Line
        text={labelText(t, step.label, running, names) || step.name}
        isNow={isNow}
        risks={notedRiskText(t, step.label)}
        facts={[
          others > 0 && t("chat.step.othersRunning", { count: others }),
          step.waitsForRoom && t("chat.step.waitsForRoom"),
          // A step that failed is not marked: the agent deals with it, and its details show the error.
          step.status === "error" && step.interrupted && t("chat.step.interrupted"),
          took >= LONG_STEP_MS && formatTurnDuration(took, language()),
        ]}
        time={running || step.startedAt === undefined ? undefined : clock.time(step.startedAt)}
        open={open}
        onToggle={onToggle}
      >
        <ToolRowDetail step={step} client={client} scopeKey={scopeKey} />
      </Line>
      {showsImages && <StepImages steps={[step]} client={client} scopeKey={scopeKey} />}
    </>
  );
});

/** A step that remembers by itself whether it is open. */
export const OwnStepLine = memo(function OwnStepLine({ step, ...of }: LineOf & { step: ProcessStep }) {
  const [open, setOpen] = usePersistedOpen(scopedPersistKey(of.scopeKey, "step", step.key));
  return <StepLine {...of} step={step} open={open} onToggle={() => setOpen(!open)} />;
});

type Steps = LineOf & { readonly steps: readonly ToolStep[] };
/** The list of a run is made anew each second of a turn at work; its steps are not. */
const sameSteps = (a: Steps, b: Steps) =>
  a.client === b.client && a.scopeKey === b.scopeKey && a.steps.length === b.steps.length && a.steps.every((step, i) => step === b.steps[i]);

/** Finished steps in a row: how many of each kind. Opened, each has its line; the same kind several times in a row is one. */
export const RunLine = memo(function RunLine({ steps, ...of }: Steps) {
  const t = useT();
  const names = useContext(StepNamesContext);
  const first = steps[0]!;
  const [open, setOpen] = usePersistedOpen(scopedPersistKey(of.scopeKey, "run", first.key));
  if (steps.length === 1) return <OwnStepLine {...of} step={first} />;
  const tally = tallyWords(t, steps);
  // Nothing to count: the first by its words, and how many they are.
  const words = tally ?? `${labelText(t, first.label, false, names) || first.name} ${t("chat.step.ofSteps", { count: steps.length })}`;
  const labels = steps.map((step) => step.label);
  return (
    <>
      <Line
        text={words}
        risks={runRiskText(t, labels, tally === undefined ? first.label : undefined)}
        facts={[steps.some((step) => step.interrupted) && t("chat.step.interrupted")]}
        open={open}
        onToggle={() => setOpen(!open)}
      >
        <div {...stylex.props(styles.nested)}>
          {runRows(steps).map((row) =>
            row.length === 1 ? <OwnStepLine key={row[0]!.key} {...of} step={row[0]!} /> : <SameKindLine key={row[0]!.key} {...of} steps={row} />,
          )}
        </div>
      </Line>
      {!open && <StepImages steps={steps} {...of} />}
    </>
  );
}, sameSteps);

/** The same kind of step several times in a row, by what each was about. */
function SameKindLine({ steps, ...of }: LineOf & { steps: readonly ToolStep[] }) {
  const t = useT();
  const [open, setOpen] = usePersistedOpen(scopedPersistKey(of.scopeKey, "merged", steps[0]!.key));
  const labels = steps.map((step) => step.label);
  const targets = [...new Set(labels.map((label) => listedTarget(t, label)).filter(Boolean))];
  return (
    <>
      <Line text={stepText(t, labels[0]!.verb, targets.join(t("common.listJoin")), false, stepPlaces(t, labels))} open={open} onToggle={() => setOpen(!open)}>
        <div {...stylex.props(styles.nested)}>
          {steps.map((step) => (
            <OwnStepLine key={step.key} {...of} step={step} />
          ))}
        </div>
      </Line>
      {!open && <StepImages steps={steps} {...of} />}
    </>
  );
}

function StepImages({ steps, client, scopeKey }: LineOf & { steps: readonly ToolStep[] }) {
  const images = steps.flatMap((step) => step.images ?? []);
  if (images.length === 0) return null;
  return <ToolImageStrip images={images} client={client} stateKey={scopedPersistKey(scopeKey, "images", steps[0]!.key)} xstyle={styles.images} />;
}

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
  // Its first line is as far from the one above as any two are.
  nested: { paddingLeft: 16, paddingTop: 2 },
  thought: { paddingInline: 0, lineHeight: lineHeight.body },
  images: { paddingBlock: 4 },
});
