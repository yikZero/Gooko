// The one line under each thing the agent said (TurnWork.tsx): how many steps came of it, or while it goes on what it is
// at. It opens on those steps, and while the agent thinks on what it thinks.
import * as stylex from "@stylexjs/stylex";
import { memo, type RefObject, useLayoutEffect, useRef, useState } from "react";
import { useT } from "../i18n.ts";
import type { ProcessStep } from "../turnAssembly.ts";
import type { NowLine } from "../turnWork.ts";
import { chatScrollOf } from "../views/conversation/chatScroll.ts";
import { usePersistedOpen } from "../views/conversation/expandState.tsx";
import { LiveThought } from "./LiveThought.tsx";
import { scopedPersistKey } from "./StepDetail.tsx";
import { Line, type LineOf, opensOn, StepBody, StepLine, stepKeyOf, useLineWords } from "./StepLine.tsx";

interface OpenThought {
  /** It may still be the one before the one that is thought now: its reader is in the middle of it. */
  readonly text: string;
  readonly isOpen: boolean;
  readonly open: () => void;
  readonly close: () => void;
  readonly onEnd: () => void;
  readonly reads: RefObject<(() => boolean) | undefined>;
}

/**
 * The thought that is open while it is thought. Once it is over it closes by itself; who stopped to read in it keeps it
 * until they are at its end, or close it. `text`: none while nothing is thought.
 */
function useOpenThought(text: string | undefined): OpenThought {
  const [isOpen, setOpen] = useState(false);
  const [held, setHeld] = useState<string>();
  const last = useRef("");
  const reads = useRef<(() => boolean) | undefined>(undefined);
  const isOver = text === undefined;
  useLayoutEffect(() => {
    if (text !== undefined) last.current = text;
  }, [text]);
  useLayoutEffect(() => {
    if (!isOver || !isOpen || held !== undefined) return;
    if (reads.current?.()) setHeld(last.current);
    else setOpen(false);
  }, [isOver, isOpen, held]);
  const close = () => {
    setHeld(undefined);
    setOpen(false);
  };
  return {
    text: held ?? text ?? last.current,
    isOpen,
    open: () => setOpen(true),
    close,
    onEnd: () => held !== undefined && close(),
    reads,
  };
}

export const GroupLine = memo(function GroupLine({
  name,
  steps,
  now,
  at,
  thought,
  isAlone = false,
  ...of
}: LineOf & {
  /** What its group goes by. */
  name: string;
  steps: readonly ProcessStep[];
  /** What the turn is at, when this is the line for it. `at`: the time on the server, for how long. */
  now?: NowLine;
  at?: number;
  /** What is being thought, while it is. */
  thought?: string;
  /** All there is to the turn is this: one more click for it would be for nothing. */
  isAlone?: boolean;
}) {
  const t = useT();
  const words = useLineWords();
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = usePersistedOpen(scopedPersistKey(of.scopeKey, "group", name));
  const lone = steps.length === 1 ? steps[0] : undefined;
  const [, setLoneOpen] = usePersistedOpen(stepKeyOf(of.scopeKey, lone));
  const live = useOpenThought(thought);
  const isListed = open && steps.length > 0;
  const isOpen = isListed || live.isOpen;
  // A step that is named by this very line has none of its own.
  const isNamed = lone !== undefined && (now === undefined || (now.is === "step" && now.step === lone));
  const isBare = isListed && isNamed;

  // It gets one as the turn goes on: what its reader has open of it stays where it is.
  const wasBare = useRef(isBare);
  useLayoutEffect(() => {
    const el = list.current;
    if (wasBare.current && !isBare && isListed && el) {
      const scroll = chatScrollOf(el);
      if (scroll && !scroll.following && scroll.shows(el)) {
        const line = el.querySelector("button");
        if (line) scroll.correct(line.getBoundingClientRect().bottom - el.getBoundingClientRect().top);
      }
    }
    wasBare.current = isBare;
  }, [isBare, isListed]);

  if (isAlone && lone) return <StepBody {...of} step={lone} />;
  if (!now && steps.length === 0 && !live.isOpen) return null;
  const isThinking = now?.is === "thinking";
  const canRead = thought !== undefined && isThinking;
  const thoughtWords = isThinking ? t("chat.step.thinking") : t("chat.step.thought");
  const toggle = () => {
    if (isOpen) {
      setOpen(false);
      live.close();
    } else {
      if (canRead) live.open();
      if (steps.length > 0) setOpen(true);
      if (isNamed) setLoneOpen(true);
    }
  };
  return (
    <Line
      {...(now ? words.ofNow(now, at ?? 0) : steps.length > 0 ? words.ofSteps(steps) : { text: thoughtWords })}
      open={isOpen}
      staysShort={steps.length === 0}
      onToggle={isOpen || canRead || steps.some(opensOn) ? toggle : undefined}
    >
      <div ref={list} {...stylex.props(!isBare && isListed && styles.list)}>
        {isListed && steps.map((step) => <StepLine key={step.key} {...of} step={step} bare={isNamed} />)}
        {(live.isOpen || (isListed && canRead)) && (
          <Line key="thought" text={thoughtWords} bare={!isListed} open={live.isOpen} staysShort onToggle={live.isOpen ? live.close : live.open}>
            {live.isOpen && <LiveThought text={live.text} reads={live.reads} onEnd={live.onEnd} client={of.client} />}
          </Line>
        )}
      </div>
    </Line>
  );
});

const styles = stylex.create({
  // Set in, as they are what the line over them counts: closer to it and to each other than it is to what was said.
  list: { display: "flex", flexDirection: "column", gap: 4, paddingLeft: 16, paddingTop: 4 },
});
