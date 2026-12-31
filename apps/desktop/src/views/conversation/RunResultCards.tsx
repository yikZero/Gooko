// How the runs an assistant was told about ended, for the person to read right where it was told:
// - Runs that ended are one quiet line (`line`, worded in triggerWords.ts), the pictures their reports show small under
//   it, and open on a report each. A turn that follows takes that line into its head (triggerLinking.ts, TurnProcess).
// - One awaiting a decision (`asking` / `questions`) stands open. Which one a card is, and the line, are the server's
//   (src/run-card-view.ts, src/shared/system-trigger.ts).

import * as stylex from "@stylexjs/stylex";
import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { TextButton } from "@/components/ui/TextButton";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconArrowUpRight } from "@/icons/central";
import { colors, fontSize, lineHeight } from "@/theme/tokens.stylex";
import type { RunResultCard } from "../../../../../src/protocol.ts";
import { lineFailed, type TriggerLine } from "../../../../../src/shared/system-trigger.ts";
import { type GookoClient, useClient } from "../../client.ts";
import { useClock } from "../../clock.ts";
import { Markdown } from "../../components/Markdown.tsx";
import { useMentions } from "../../components/MentionChip.tsx";
import { PrMark } from "../../components/PrMark.tsx";
import type { ProcessImage } from "../../components/TurnProcess.tsx";
import { prStateKey } from "../../format.ts";
import { type PlainMessageKey, useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { conversationStyles } from "./conversation.styles.ts";
import { usePersistedOpen } from "./expandState.tsx";
import { NotesLine } from "./NotesLine.tsx";
import { ReportPictures } from "./ReportPictures.tsx";
import { ToolImageStrip } from "./ToolImageStrip.tsx";
import { triggerWords } from "./triggerWords.ts";

/** One that is done says nothing of it. */
const STATE_KEY: Record<Exclude<RunResultCard["state"], "done">, PlainMessageKey> = {
  asking: "chat.resultAsking",
  error: "chat.resultError",
  stopped: "chat.resultStopped",
};

/** About six lines of the reply; the rest one click away. */
const CLAMP_PX = 150;

/** Results no turn has taken in: the closed ones as a line, the others open. */
export const RunResultCards = memo(function RunResultCards({
  client,
  cards,
  line,
  itemId,
  highlighted,
}: {
  client: GookoClient;
  cards: readonly RunResultCard[];
  line?: TriggerLine;
  itemId: string;
  highlighted?: boolean;
}) {
  const closed = useMemo(() => cards.filter((card) => !card.expanded), [cards]);
  const waiting = useMemo(() => cards.filter((card) => card.expanded), [cards]);
  return (
    <div {...stylex.props(styles.list, highlighted && conversationStyles.msgJumpHighlight)} data-item-id={itemId}>
      {closed.length > 0 && <ResultsLine client={client} cards={closed} line={line} itemId={`${itemId}:results`} />}
      {waiting.map((card, index) => (
        <div key={`${card.conversationId}-${index}`} {...stylex.props(styles.waiting)}>
          <Report client={client} card={card} stateKey={`result:${itemId}:${index}`} />
        </div>
      ))}
    </div>
  );
});

function ResultsLine({ client, cards, line, itemId }: { client: GookoClient; cards: readonly RunResultCard[]; line?: TriggerLine; itemId: string }) {
  const t = useT();
  const [open, setOpen] = usePersistedOpen(`notes:${itemId}`);
  const label = line ? triggerWords([line], t) : cards.map((card) => card.title).join(t("common.listJoin"));
  return (
    <div>
      <NotesLine label={label} dot={line && lineFailed(line) ? "idle" : undefined} itemId={itemId}>
        <RunReports client={client} cards={cards} stateKey={itemId} />
      </NotesLine>
      <ReportPictures client={client} cards={cards} hidden={open} onShowAll={() => setOpen(true)} />
    </div>
  );
}

/** What each run said last, under its task's name: what a line that says they came back opens on. */
export const RunReports = memo(function RunReports({ client, cards, stateKey }: { client: GookoClient; cards: readonly RunResultCard[]; stateKey: string }) {
  return (
    <div {...stylex.props(styles.reports)}>
      {cards.map((card, index) => (
        <Report key={`${card.conversationId}-${index}`} client={client} card={card} stateKey={`report:${stateKey}:${index}`} />
      ))}
    </div>
  );
});

function Report({ client, card, stateKey }: { client: GookoClient; card: RunResultCard; stateKey: string }) {
  const t = useT();
  const clock = useClock();
  const { onOpen } = useMentions();
  const live = useClient(client, () => client.conversations.find((c) => c.id === card.conversationId));
  const title = live?.title || card.title;
  const pr = card.kind === "session" ? live?.pr : undefined;
  // A task's conversation can be opened whether or not it is finished; a removed assistant's is not linked.
  const target = live || card.kind === "session" ? card.conversationId : undefined;
  const [open, setOpen] = usePersistedOpen(stateKey);
  // The screenshots its report does not show stay in its task, unless the person has to decide on them.
  const images = useMemo<ProcessImage[]>(
    () =>
      (card.expanded ? (card.galleryIds ?? []) : []).flatMap((id, i) => {
        const file = card.files?.[id];
        return file ? [{ key: `${id}-${i}`, file, source: "path" as const }] : [];
      }),
    [card.expanded, card.galleryIds, card.files],
  );
  const body = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(false);
  // Whether the reply runs past the clamp, open or not (it grows as its pictures load).
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    const measure = () => setOverflows(el.scrollHeight > CLAMP_PX + 1);
    measure();
    const observer = new ResizeObserver(measure);
    for (const child of Array.from(el.children)) observer.observe(child);
    return () => observer.disconnect();
  }, []);
  const clamped = !open;
  return (
    <div {...stylex.props(styles.card)}>
      <div {...stylex.props(styles.head)}>
        {target && onOpen ? (
          <Tooltip content={t("chat.notesOpen")}>
            <button
              type="button"
              data-selectable=""
              {...stylex.props(styles.title, styles.titleLink, !card.expanded && styles.reportTitle)}
              onClick={() => onOpen(target, title)}
            >
              <span {...stylex.props(styles.titleText)}>{title}</span>
              <Icon icon={IconArrowUpRight} size={12} />
            </button>
          </Tooltip>
        ) : (
          <span {...stylex.props(styles.title, !card.expanded && styles.reportTitle)}>
            <span {...stylex.props(styles.titleText)}>{title}</span>
          </span>
        )}
        {card.state !== "done" && (
          <span {...stylex.props(styles.meta, card.state === "error" && styles.error, card.state === "asking" && styles.asking)}>
            {t(STATE_KEY[card.state])}
          </span>
        )}
        {pr && (
          <span {...stylex.props(styles.meta)} title={[`PR #${pr.number}`, t(prStateKey(pr.tone))].join(t("common.factJoin"))}>
            <PrMark number={pr.number} tone={pr.tone} />
          </span>
        )}
        <span {...stylex.props(styles.meta)}>{clock.time(card.at)}</span>
      </div>
      {card.reply && (
        <>
          <div ref={body} {...stylex.props(styles.body, clamped && styles.bodyClamped, clamped && overflows && styles.bodyFaded)}>
            <Markdown client={client} files={card.files}>
              {card.reply}
            </Markdown>
          </div>
          {(overflows || open) && (
            <TextButton aria-expanded={open} onClick={() => setOpen((v) => !v)}>
              {open ? t("chat.resultShowLess") : t("chat.resultShowAll")}
            </TextButton>
          )}
          {open && card.cut && <span {...stylex.props(styles.note)}>{t("chat.resultCut")}</span>}
        </>
      )}
      {card.questions?.length ? (
        <ul {...stylex.props(styles.questions)}>
          {card.questions.map((question, index) => (
            <li key={`${index}:${question}`}>{question}</li>
          ))}
        </ul>
      ) : null}
      {images.length > 0 && <ToolImageStrip images={images} client={client} stateKey={`${stateKey}:images`} />}
    </div>
  );
}

const styles = stylex.create({
  list: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    width: "100%",
    minWidth: 0,
  },
  card: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: 6,
    width: "100%",
    minWidth: 0,
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    color: colors.text,
  },
  waiting: {
    paddingLeft: 12,
    borderLeftWidth: 2,
    borderLeftStyle: "solid",
    borderLeftColor: colors.line,
  },
  reports: {
    display: "flex",
    flexDirection: "column",
    gap: 16,
  },
  head: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    columnGap: 8,
    rowGap: 2,
    maxWidth: "100%",
    minWidth: 0,
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
  },
  title: {
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    minWidth: 0,
    maxWidth: "100%",
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    fontSize: "inherit",
    lineHeight: "inherit",
    color: colors.text,
  },
  titleLink: {
    color: {
      default: colors.text,
      ":hover": colors.ink,
    },
  },
  // What the reports under one line are told apart by.
  reportTitle: { color: colors.ink },
  titleText: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  meta: {
    display: "inline-flex",
    alignItems: "center",
    flexShrink: 0,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
  },
  error: { color: colors.ink },
  asking: { color: colors.warn },
  body: {
    width: "100%",
    minWidth: 0,
  },
  bodyClamped: {
    maxHeight: CLAMP_PX,
    overflow: "hidden",
  },
  bodyFaded: {
    maskImage: "linear-gradient(to bottom, black 70%, transparent)",
  },
  note: {
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.muted,
  },
  questions: {
    margin: 0,
    paddingLeft: 20,
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    color: colors.text,
  },
});
