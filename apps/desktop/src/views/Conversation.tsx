// One conversation rendered from Pi's session entries: user messages, grouped assistant turns (unified collapsible
// thinking + tool process bars, Streamdown answers, deduplicated tool images, receipts), Gooko's notes, and hover actions.

import * as stylex from "@stylexjs/stylex";
import {
  Fragment,
  memo,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Dot } from "@/components/ui/Dot";
import { EmptyState } from "@/components/ui/EmptyState";
import { HoverCard } from "@/components/ui/HoverCard";
import { Loading, Skeleton } from "@/components/ui/Skeleton";
import { toast } from "@/components/ui/Toaster";
import { IconBubble2 } from "@/icons/central";
import { messageHoverMarker } from "@/theme/markers.stylex";
import { sharedStyles } from "@/theme/shared.styles";
import type { DockNext, ProjectedEntry, RetryStatus } from "../../../../src/protocol.ts";
import { isLongTermId } from "../../../../src/shared/conversation-ids.ts";
import { humanizeGookoUris } from "../../../../src/shared/gooko-uri.ts";
import type { ConversationView, GookoClient, QueuedMessage } from "../client.ts";
import { ImageGalleryProvider } from "../components/imageGallery.tsx";
import { Markdown } from "../components/Markdown.tsx";
import { TurnEndLine } from "../components/TurnEndLine.tsx";
import { type ProcessStep, TurnProcess } from "../components/TurnProcess.tsx";
import { StepsVariantContext, TurnWork } from "../components/TurnWork.tsx";
import type { AnsweredItem } from "../decisions.ts";
import { fileResolver } from "../files/resolver.ts";
import { coversSeq } from "../historyMerge.ts";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import { copyableMarkdown } from "../markdownBreaks.ts";
import { isShownInTurn, shownReceipts } from "../receipts.ts";
import {
  assembleTurnBase,
  mergeTurnDraft,
  type RunningTools,
  runningToolsOf,
  type TurnCompaction,
  type TurnSegment,
  turnStopNote,
  visibleTurnSegments,
} from "../turnAssembly.ts";
import { flattenFoldedTimeline, foldedWhileLive, foldTurnSegments } from "../turnFolding.ts";
import { AnchorKeeper } from "./conversation/anchorKeeper.ts";
import { CompactionItem } from "./conversation/CompactionItem.tsx";
import { ConversationScrollChrome, type ScrollChromeHandle } from "./conversation/ConversationScrollChrome.tsx";
import { CompactionStatus, UnsentStatus } from "./conversation/ConversationStatuses.tsx";
import { ChatScroll } from "./conversation/chatScroll.ts";
import { compactingShows } from "./conversation/compactingShows.ts";
import { conversationStyles as styles } from "./conversation/conversation.styles.ts";
import { linkTurnDecisions } from "./conversation/decisionTimeline.ts";
import { EntryBoundary, Gap } from "./conversation/EntryBoundary.tsx";
import { ConversationExpandProvider, useConversationExpandStore } from "./conversation/expandState.tsx";
import { extractGalleryCatalog } from "./conversation/galleryCatalog.ts";
import { joinWordlessTurns, type TurnPlaces } from "./conversation/joinTurns.ts";
import { MessageCopy } from "./conversation/MessageCopy.tsx";
import { NoticeEntryRow } from "./conversation/NoticeItem.tsx";
import { PendingNotes } from "./conversation/PendingNotes.tsx";
import { pendingSteerBubbles } from "./conversation/PendingSteerBubbles.tsx";
import { AskPreviewContent, answerTo, DecisionReceipt } from "./conversation/PreviewCards.tsx";
import { QuoteToolbar } from "./conversation/QuoteToolbar.tsx";
import { quotedSeq } from "./conversation/quoting.ts";
import { ReceiptLine } from "./conversation/ReceiptLine.tsx";
import { initialRenderFrom, revealOlder, windowEntries } from "./conversation/renderWindow.ts";
import { hasOpenRunCard, type Rhythm, rhythmChain } from "./conversation/rhythm.ts";
import {
  getRememberedScrollPosition,
  offerLatest,
  placeOnOpening,
  RememberScrollPosition,
  ROW_ID_ATTR,
  rememberScrollPosition,
  rowSelector,
  viewportAnchorShift,
} from "./conversation/scrollMemory.ts";
import { endsAnswer, type SendingMessage, sendingEntry } from "./conversation/sendingEcho.ts";
import { StandaloneTriggerLine } from "./conversation/systemTriggers.tsx";
import { linkSystemTriggers, type ProjectedTriggerEntry, type TriggerTimelineItem } from "./conversation/triggerLinking.ts";
import { createTurnStabilizerCache, pruneTurnStabilizerCache, rememberedTurnIds, rememberTurnIds, stabilizeTurnSlice } from "./conversation/turnMemo.ts";
import { MessageTimestamp, type QueuedActions, UserItem } from "./conversation/UserItem.tsx";
import { useReaderScroll } from "./conversation/useReaderScroll.ts";
import { useRevealSteps } from "./conversation/useRevealSteps.ts";
import type { SettingsSection } from "./Sidebar.tsx";

type ProjectedAssistantEntry = Extract<ProjectedEntry, { readonly kind: "assistant" }>;
type ProjectedToolResultEntry = Extract<ProjectedEntry, { readonly kind: "tool_result" }>;
type ProjectedUserEntry = Extract<ProjectedEntry, { readonly kind: "user" }>;
type ProjectedNoticeEntry = Extract<ProjectedEntry, { readonly kind: "notice" }>;

const EMPTY_ENTRIES: readonly ProjectedAssistantEntry[] = [];
const EMPTY_STEPS: readonly ProcessStep[] = [];
const isAside = (step: ProcessStep) => step.kind === "organized";
const ALWAYS = () => true;

type DraftParts = ConversationView["draft"]["parts"];

type DisplayItem =
  | { kind: "notice"; id: string; entry: ProjectedNoticeEntry }
  | { kind: "compaction"; id: string; entry: TurnCompaction }
  | { kind: "trigger"; id: string; entry: ProjectedTriggerEntry }
  | { kind: "user"; id: string; entry: ProjectedUserEntry }
  | { kind: "assistant"; id: string; entries: ProjectedAssistantEntry[]; compactions?: readonly TurnCompaction[]; earlierMs?: number };

/** Memoized assistant turn: merges consecutive assistant entries (tool rounds + final answer) into one cohesive block. */
const AssistantTurnItem = memo(function AssistantTurnItem({
  entries,
  compactions,
  earlierMs = 0,
  results,
  draftParts,
  streaming,
  madeWay = false,
  goesOn = false,
  mayFold = ALWAYS,
  retry,
  organizing,
  isLatest,
  atWindowEdge = false,
  pendingAskCallId,
  askedMeanwhile,
  answeredItems,
  absorbedAnswerItems,
  triggers,
  liveStartedAt,
  next,
  onQuickReply,
  onRetry,
  onRevealDecision,
  client,
  onOpenSettings,
  itemId,
  highlighted,
  revealSeq,
  speaker,
}: {
  /** Who says it, for a screen reader: on screen its place and shape do. */
  speaker: string;
  entries: readonly ProjectedAssistantEntry[];
  /** The compactions that came by themselves while it went on. */
  compactions?: readonly TurnCompaction[];
  /** What the turns joined to it took (`joinWordlessTurns`). */
  earlierMs?: number;
  results: ReadonlyMap<string, ProjectedToolResultEntry>;
  /** What is streaming now (`LiveDraft.parts`). */
  draftParts?: DraftParts;
  streaming: boolean;
  /** Its person wrote something, and it is only ending its sentence: what it does next is drawn below their message. */
  madeWay?: boolean;
  /** Its person wrote something, and the turn goes on below that. */
  goesOn?: boolean;
  /** Whether what was said before may fold now: not under a reader who scrolled up to it. */
  mayFold?: () => boolean;
  retry?: RetryStatus;
  /** Its memory is being organized. */
  organizing?: { readonly overflow: boolean };
  isLatest: boolean;
  /** The last turn of a history window with newer entries not loaded. */
  atWindowEdge?: boolean;
  pendingAskCallId?: string;
  /** The cards the agent goes on without that still wait for an answer; only where this turn asked one. */
  askedMeanwhile?: ReadonlySet<string>;
  answeredItems?: readonly AnsweredItem[];
  absorbedAnswerItems?: readonly AnsweredItem[];
  triggers?: readonly TriggerTimelineItem[];
  /** When the live turn began (`ConversationState.turnStartedAt`): its head and a thought with nothing to quote yet count from it. */
  liveStartedAt?: number;
  /** The quick replies offered under the latest turn (`Dock.next`). */
  next?: DockNext;
  onQuickReply?: (label: string, callId: string) => Promise<boolean>;
  /** Asks for a reply that failed again, as the owner's message. */
  onRetry?: () => Promise<boolean>;
  onRevealDecision?: () => void;
  client: GookoClient;
  onOpenSettings?: (section: SettingsSection) => void;
  itemId?: string;
  highlighted?: boolean;
  revealSeq?: number; // jumped to this entry: its tool steps open
}) {
  const t = useT();

  // The running tools stay one object while only text streams, so the stored part below is not redone for each delta.
  const toolsRef = useRef<RunningTools | undefined>(undefined);
  const runningTools = useMemo(() => {
    toolsRef.current = runningToolsOf(draftParts, toolsRef.current);
    return toolsRef.current;
  }, [draftParts]);
  // Completed segments and tool-image candidates, independently of 60fps draft deltas (turnAssembly.ts).
  const base = useMemo(
    () => assembleTurnBase({ turnId: itemId, entries, results, runningTools, streaming, triggers, compactions }),
    [itemId, entries, results, runningTools, streaming, triggers, compactions],
  );
  // The server sends receipts only in a person's own Gooko.
  const receipts = useMemo(
    () => shownReceipts(base.receipts.filter(isShownInTurn), (projectId) => client.projects.find((p) => p.id === projectId)?.title ?? projectId),
    [base.receipts, client],
  );

  const { segments, assistantText } = useMemo(
    () => mergeTurnDraft(base, { streaming, draftParts, startedAt: liveStartedAt, organizing }),
    [base, streaming, draftParts, liveStartedAt, organizing],
  );

  const stepsVariant = useContext(StepsVariantContext);
  const { askedBatches, todo } = base;
  const stopNote = turnStopNote(base, atWindowEdge);

  const { turnFiles } = base;
  // A tool's picture is hidden when the answer's Markdown already embeds it.
  const filteredSegments = useMemo<readonly TurnSegment[]>(() => visibleTurnSegments(base, segments), [base, segments]);

  // What was on screen as its person wrote stays as they had it: it folds when the conversation is opened again.
  const [settled, setSettled] = useState({ streaming, staysOpen: false });
  if (settled.streaming !== streaming) setSettled({ streaming, staysOpen: !streaming && goesOn });
  const open = streaming || settled.staysOpen;
  const folded = useMemo(() => foldTurnSegments(filteredSegments, stopNote !== undefined, isAside), [filteredSegments, stopNote]);
  // At work, what was said before the latest folds into the head, and stays there. It waits for a reader who scrolled up.
  const writes = Boolean(streaming && draftParts?.some((part) => part.type === "text" && part.text.trim()));
  const due = useMemo(() => foldedWhileLive(filteredSegments, writes), [filteredSegments, writes]);
  const [underHead, setUnderHead] = useState(due);
  useLayoutEffect(() => {
    if (open && (due.size !== underHead.size || [...due].some((key) => !underHead.has(key))) && mayFold()) setUnderHead(due);
  }, [open, due, underHead, mayFold]);
  /** The steps before anything was said are listed under the head itself. */
  const first = filteredSegments[0];
  const leading = open && first?.kind === "process" && !underHead.has(first.key) ? first : undefined;
  const headSteps = useMemo<readonly ProcessStep[]>(() => {
    if (!open) return flattenFoldedTimeline(folded);
    if (leading) return leading.steps;
    return filteredSegments.flatMap((seg): readonly ProcessStep[] =>
      !underHead.has(seg.key) ? [] : seg.kind === "process" ? seg.steps : [{ kind: "narration", key: seg.key, text: seg.text, files: seg.files }],
    );
  }, [open, folded, leading, filteredSegments, underHead]);

  const turnDurationMs = (streaming && !madeWay) || base.turnMs === undefined ? undefined : base.turnMs + earlierMs;

  // Whether the head is open persists in ConversationExpandProvider across remounts (the conversation
  // left and opened again) and resyncs cleanly if `itemId` or conversation changes.
  const expandStore = useConversationExpandStore();
  const [localOpen, setLocalOpen] = useState<{ scope: string | undefined; map: Readonly<Record<string, boolean>> }>({
    scope: itemId,
    map: {},
  });
  const localMap = localOpen.scope === itemId ? localOpen.map : {};
  const subscribeExpand = useCallback((listener: () => void) => (expandStore && itemId ? expandStore.subscribe(listener) : () => {}), [expandStore, itemId]);
  const processSnapshot = useCallback(() => (expandStore && itemId ? expandStore.get(`turn:${itemId}:__turn`) : undefined), [expandStore, itemId]);
  useSyncExternalStore(subscribeExpand, processSnapshot, processSnapshot);
  const readOpen = (key: string): boolean | undefined => (expandStore && itemId ? expandStore.get(`turn:${itemId}:${key}`) : localMap[key]);
  const writeOpen = useCallback(
    (key: string, open: boolean) => {
      if (expandStore && itemId) expandStore.set(`turn:${itemId}:${key}`, open);
      else setLocalOpen((prev) => ({ scope: itemId, map: { ...(prev.scope === itemId ? prev.map : {}), [key]: open } }));
    },
    [expandStore, itemId],
  );
  const setOpen = useCallback((key: string) => (open: boolean) => writeOpen(key, open), [writeOpen]);
  const handleTurnProcessToggle = useCallback((open: boolean, key?: string) => writeOpen(key ?? "__turn", open), [writeOpen]);
  const stoppedInfo = useMemo(() => (stopNote && stopNote.kind !== "error" ? { kind: stopNote.kind, latest: isLatest } : undefined), [stopNote, isLatest]);
  useRevealSteps(revealSeq, entries, filteredSegments, setOpen);
  // A card answered in the turn stands where it was asked: what the turn did with the answer comes under it.
  const { answeredInTurn } = base;
  const answeredLast = answeredInTurn.at(-1)?.at === segments.length;
  const receiptBetween = (from: number, to: number) => {
    const cards = answeredInTurn.filter((card) => card.at >= from && card.at <= to);
    if (cards.length === 0) return null;
    return <DecisionReceipt key={cards[0]!.callId} questions={cards.flatMap((card) => card.questions)} answers={cards.flatMap((card) => card.answers)} />;
  };
  const working = streaming && !madeWay;
  /** The turn waits on that card, rather than going on with what does not depend on it. */
  const heldByAsk = pendingAskCallId !== undefined && !askedMeanwhile?.has(pendingAskCallId);
  const waitingForAnswer = streaming && heldByAsk;
  const lastTextIdx = filteredSegments.findLastIndex((seg) => seg.kind === "text");
  /** What stands under the head, each where it came. The steps that just folded stay one time more, closed: they close, not vanish. */
  const rows = filteredSegments.flatMap((seg, at) => {
    if (seg === leading) return [];
    if (!open)
      return folded.folded ? (seg.key === folded.finalText?.key ? [{ seg, at, isGone: false }] : []) : seg.kind === "text" ? [{ seg, at, isGone: false }] : [];
    if (!underHead.has(seg.key)) return [{ seg, at, isGone: false }];
    return seg.kind === "process" && at > 0 && at === lastTextIdx - 1 ? [{ seg, at, isGone: true }] : [];
  });
  // PROTOTYPE: the head, what was said and the steps in one piece (components/TurnWork.tsx). Broken off, it stays as it was.
  const showsWork = open || (stopNote !== undefined && isLatest);
  const hasWork =
    stepsVariant !== undefined && (filteredSegments.some((seg) => seg.kind === "process") || (working && (segments.length === 0 || waitingForAnswer)));
  const workSegments = useMemo(
    () => (showsWork ? filteredSegments : filteredSegments.filter((seg) => seg.key !== folded.finalText?.key)),
    [showsWork, filteredSegments, folded],
  );
  /** Words alone need no head: they show by themselves that it works. */
  const hasHead =
    hasWork ||
    headSteps.length > 0 ||
    (working && (segments.length === 0 || waitingForAnswer || answeredInTurn.length > 0 || rows.some(({ seg }) => seg.kind === "process")));
  const note = retry && working ? t("chat.retrying", { attempt: retry.attempt, maxAttempts: retry.maxAttempts }) : undefined;
  const lastRow = rows.at(-1);
  /** The line of the step it is on is the last of the turn. */
  const noteAt = note === undefined ? undefined : !lastRow ? "head" : lastRow.seg.kind === "process" && !lastRow.isGone ? lastRow.seg.key : "end";
  // Once the user answers via the structured card and that message was absorbed into this turn,
  // render the merged inline decision receipt inside this turn instead of a separate user bubble + standalone asked pill.
  const hasStructuredAnswer = Boolean(answeredItems && answeredItems.length > 0);
  /** The answers that came as a message once the turn was over: they stand at its end. */
  const answersAfter = useMemo(
    () => absorbedAnswerItems?.slice(answeredInTurn.reduce((count, card) => count + card.answers.length, 0)),
    [absorbedAnswerItems, answeredInTurn],
  );
  /** The questions those answers are of: the turn may have asked others since, without waiting. */
  const receiptQuestions = useMemo(() => {
    const answered = askedBatches.filter((batch) => batch.questions.some((q) => answerTo(q, answersAfter)));
    return (answered.length > 0 ? answered : askedBatches.slice(-1)).flatMap((batch) => batch.questions);
  }, [askedBatches, answersAfter]);
  const showAnswersAfter = Boolean(answersAfter?.length) && receiptQuestions.length > 0 && !heldByAsk;
  const isPendingAsk = (callId: string) => callId === pendingAskCallId || Boolean(askedMeanwhile?.has(callId));
  const visibleAskedBatches = askedBatches.filter((batch) => isPendingAsk(batch.callId) || !hasStructuredAnswer);
  const copySource = folded.folded ? (folded.finalText?.text ?? "") : assistantText;
  const showCopy = !streaming && Boolean(copySource.trim());
  const answerSeq = showCopy ? quotedSeq({ entries }) : undefined;
  const turnTimestamp = streaming ? undefined : base.repliedAt;
  if (
    !hasHead &&
    rows.length === 0 &&
    receipts.length === 0 &&
    visibleAskedBatches.length === 0 &&
    answeredInTurn.length === 0 &&
    !showAnswersAfter &&
    !stopNote &&
    !(isLatest && (todo || next))
  ) {
    return null;
  }

  return (
    <article
      aria-label={speaker}
      {...stylex.props(styles.msgAssistant, highlighted && styles.msgJumpHighlight, messageHoverMarker)}
      data-ui-message=""
      data-item-id={itemId}
      data-latest={isLatest ? "true" : undefined}
    >
      {hasWork && stepsVariant && (
        <TurnWork
          variant={stepsVariant}
          segments={workSegments}
          client={client}
          scopeKey={itemId}
          active={working}
          shows={showsWork}
          underHead={underHead}
          writes={writes}
          activeLabel={waitingForAnswer ? t("chat.waitingForAnswer") : undefined}
          note={note}
          startedAt={working && liveStartedAt !== undefined ? liveStartedAt + base.waitedMs : undefined}
          durationMs={turnDurationMs}
          broken={
            stoppedInfo && !isLatest
              ? t(stoppedInfo.kind === "aborted" ? "chat.stoppedShort" : stoppedInfo.kind === "length" ? "chat.truncatedShort" : "chat.cutShort")
              : undefined
          }
          open={readOpen("__turn") ?? false}
          onOpenChange={handleTurnProcessToggle}
        />
      )}
      {hasHead && !hasWork && (
        <TurnProcess
          steps={headSteps}
          active={working}
          autoOpen={leading !== undefined}
          startedAt={working && liveStartedAt !== undefined ? liveStartedAt + base.waitedMs : undefined}
          activeLabel={waitingForAnswer ? t("chat.waitingForAnswer") : undefined}
          note={noteAt === "head" ? note : undefined}
          durationMs={turnDurationMs}
          stopped={streaming ? undefined : stoppedInfo}
          unanswered={!streaming && (!folded.answered || stopNote !== undefined)}
          client={client}
          scopeKey={itemId}
          segmentKey="__turn"
          manualOpen={readOpen("__turn")}
          onManualOpenChange={handleTurnProcessToggle}
        />
      )}
      {(hasWork && showsWork ? [] : rows).map(({ seg, at, isGone }, i) => (
        <Fragment key={seg.key}>
          {receiptBetween(i === 0 ? 0 : rows[i - 1]!.at + 1, at)}
          {seg.kind === "process" ? (
            <TurnProcess
              headless
              steps={seg.steps}
              active={working && at === filteredSegments.length - 1}
              autoOpen={!isGone}
              note={noteAt === seg.key ? note : undefined}
              scopeKey={itemId}
              client={client}
            />
          ) : (
            <Markdown
              client={client}
              streaming={streaming && at === lastTextIdx}
              files={seg.files}
              reply
              finalAnswer={at === lastTextIdx && (!open || at === filteredSegments.length - 1)}
            >
              {seg.text}
            </Markdown>
          )}
        </Fragment>
      ))}
      {noteAt === "end" && !hasWork && <TurnProcess headless steps={EMPTY_STEPS} active note={note} />}
      {receiptBetween(rows.length > 0 ? rows.at(-1)!.at + 1 : 0, segments.length)}
      {showAnswersAfter && answersAfter && <DecisionReceipt questions={receiptQuestions} answers={answersAfter} />}
      {(receipts.length > 0 || visibleAskedBatches.length > 0) && (
        <div {...stylex.props(styles.receiptStrip)}>
          {visibleAskedBatches.map((batch) => {
            const first = batch.questions[0]!;
            const summary = batch.questions.length === 1 ? first.header || first.question : t("decision.questionCount", { count: batch.questions.length });
            const isPending = isPendingAsk(batch.callId);
            return isPending && onRevealDecision ? (
              <button
                key={batch.callId}
                type="button"
                {...stylex.props(styles.receiptPill, styles.receiptPillLink, styles.receiptPillAskPending)}
                onClick={onRevealDecision}
              >
                <Dot tone="wait" />
                <span {...stylex.props(styles.receiptPillText)}>{t("decision.askedWaiting", { summary })}</span>
              </button>
            ) : (
              <HoverCard
                key={batch.callId}
                side="top"
                align="start"
                offset={8}
                openDelay={240}
                closeDelay={180}
                width={344}
                xstyle={styles.askPreviewCard}
                content={<AskPreviewContent questions={batch.questions} answers={answeredItems} />}
              >
                <div {...stylex.props(styles.receiptPill, styles.receiptPillPreview)}>
                  <Icon icon={IconBubble2} className={stylex.props(styles.receiptPillIcon).className} />
                  <span {...stylex.props(styles.receiptPillText)}>{t("decision.askedDone", { summary })}</span>
                </div>
              </HoverCard>
            );
          })}
          {receipts.map((receipt) => (
            <ReceiptLine key={receipt.key} receipt={receipt} client={client} onOpenSettings={onOpenSettings} />
          ))}
        </div>
      )}
      {!streaming && (
        <TurnEndLine
          stop={stopNote}
          todo={todo}
          latest={isLatest}
          replies={next?.replies}
          repliesXstyle={styles.msgReplies}
          onReply={next && onQuickReply ? (label) => onQuickReply(label, next.callId) : undefined}
          onRetry={onRetry}
          hasProcess={folded.folded && headSteps.length > 0}
          onOpenSettings={client.selfInfo?.user.role !== "member" ? onOpenSettings : undefined}
        />
      )}
      {(showCopy || (turnTimestamp !== undefined && !showAnswersAfter && !answeredLast)) && (
        <div {...stylex.props(isLatest ? styles.msgAssistantFooterLatest : styles.msgAssistantFooterEarlier)}>
          {showCopy && <MessageCopy text={humanizeGookoUris(copyableMarkdown(copySource), turnFiles)} seq={answerSeq} rest={isLatest ? "dim" : "hidden"} />}
          {turnTimestamp !== undefined && <MessageTimestamp at={turnTimestamp} hoverOnly={isLatest} />}
        </div>
      )}
    </article>
  );
});

/** Load the older page while the reader is within this of the top, so it is there before they reach it. */
function prefetchMargin(el: HTMLElement): number {
  return Math.max(1000, el.clientHeight * 1.5);
}

/** One entry that fails to render shows a line instead of blanking the window. */
function findItemIdForSeq(items: readonly DisplayItem[], targetSeq: number): string | undefined {
  let closestId: string | undefined;
  let closestDist = Number.POSITIVE_INFINITY;
  for (const item of items) {
    const seqs = item.kind === "assistant" ? item.entries.map((e) => e.seq) : [item.entry.seq];
    if (seqs.length === 0) continue;
    const min = seqs[0]!;
    const max = seqs[seqs.length - 1]!;
    if (targetSeq >= min && targetSeq <= max) return item.id;
    const dist = Math.min(Math.abs(targetSeq - min), Math.abs(targetSeq - max));
    if (dist < closestDist) {
      closestDist = dist;
      closestId = item.id;
    }
  }
  return closestId;
}

export interface ConversationHandle {
  scrollToBottom(): void;
}

export function Conversation({
  conversationRef,
  id,
  kind,
  view,
  client,
  assistantName,
  empty,
  serverOff,
  pendingAskCallId,
  pendingSteers,
  waitingIds,
  queuedActions,
  sending,
  jumpSeq,
  jumpNonce,
  onQuickReply,
  onRetry,
  onRevealDecision,
  onOpenSettings,
  onSelectConversation,
  onRestoreUnsent,
}: {
  conversationRef?: RefObject<ConversationHandle | null>;
  id: string;
  kind?: "main" | "assistant" | "session" | "run";
  view: ConversationView;
  client: GookoClient;
  /** What its assistant is called. */
  assistantName?: string;
  /** What a conversation without a message shows. */
  empty?: ReactNode;
  /** This computer's server is turned off: nothing is on its way, so no skeleton. */
  serverOff?: boolean;
  pendingAskCallId?: string;
  /** Steer messages sent but not yet delivered to the model: shown at the tail right away so a send never looks lost. */
  pendingSteers?: readonly QueuedMessage[];
  /** Of those, the ones on their way to the agent rather than in its queue. */
  waitingIds?: ReadonlySet<string>;
  queuedActions?: QueuedActions;
  /** Messages sent from here, or held by the host to start a turn, that the conversation does not show yet (`sendingEcho.ts`). */
  sending?: readonly SendingMessage[];
  jumpSeq?: number;
  jumpNonce?: number;
  /** Sends a quick reply of the latest turn (`Dock.next`) as the owner's message naming its call. */
  onQuickReply?: (label: string, callId: string) => Promise<boolean>;
  /** Asks for a reply that failed again, as the owner's message. */
  onRetry?: () => Promise<boolean>;
  onRevealDecision?: () => void;
  onOpenSettings?: (section: SettingsSection) => void;
  onSelectConversation?: (id: string) => void;
  onRestoreUnsent?: () => void;
}) {
  const t = useT();
  const speaker = assistantName ?? t("search.roleAssistant");
  // Gooko and long-term assistants compact on their own (docs/memory.md): out of sight unless someone waits on it.
  const longTerm = kind ? kind === "main" || kind === "assistant" : isLongTermId(id);
  const box = useRef<HTMLDivElement>(null);
  const [scroll] = useState(() => new ChatScroll(jumpSeq && jumpSeq > 0 ? "jumping" : placeOnOpening(id)));
  // The scroll container, as state for what needs it attached; restoration resets when <Activity> detaches it.
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const setBoxRef = useCallback(
    (node: HTMLDivElement | null) => {
      box.current = node;
      scroll.attach(node);
      if (!node) restoredIdRef.current = undefined;
      setScrollEl(node);
    },
    [scroll],
  );
  const contentRef = useRef<HTMLDivElement>(null);
  const chromeRef = useRef<ScrollChromeHandle>(null);
  const restoredIdRef = useRef<string | undefined>(undefined);
  const scrollRafRef = useRef(0);
  // The reading position was placed (restored, landed at the bottom or by a jump): only then is it worth remembering.
  const placed = useRef(false);
  const prevId = useRef(id);
  const turnCacheIdRef = useRef(id);
  const placesRef = useRef<TurnPlaces>(new Map());
  const turnCacheRef = useRef(createTurnStabilizerCache<ProjectedAssistantEntry, ProjectedToolResultEntry>());
  const [highlightItemId, setHighlightItemId] = useState<string | undefined>(undefined);
  const handledJumpRef = useRef<string>("");
  const fetchingJumpRef = useRef<string>("");
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const firstSeq = view.entries[0]?.seq ?? 0;
  const lastSeq = view.entries[view.entries.length - 1]?.seq ?? 0;
  // The newest entry the reader has seen: all of them while following the bottom, none of the later ones once they left it.
  const seenSeq = useRef(lastSeq);
  const lastSeqRef = useRef(lastSeq);
  /** What the way down is told (`awaySince`) `dist` px above the bottom. */
  const awaySince = useCallback(
    (dist: number) => {
      if (scroll.following) seenSeq.current = lastSeqRef.current;
      return !scroll.following && dist > 140 ? seenSeq.current : undefined;
    },
    [scroll],
  );
  useLayoutEffect(() => {
    lastSeqRef.current = lastSeq;
    if (scroll.following) seenSeq.current = lastSeq;
  }, [lastSeq, scroll]);
  const hasMoreHistory = view.loaded && view.entries.length < view.total && firstSeq > 1;
  // What of the loaded history is rendered (renderWindow.ts): decided as it first shows loaded, before anything mounts.
  const [renderFrom, setRenderFrom] = useState<number | undefined>(undefined);
  let from = renderFrom ?? 0;
  if (renderFrom === undefined && view.loaded) {
    const jumping = Boolean(jumpSeq && jumpSeq > 0);
    const mem = jumping ? undefined : getRememberedScrollPosition(id);
    from = initialRenderFrom(view.entries, !jumping && (!mem || mem.pinned));
    setRenderFrom(from);
  }
  const entries = useMemo(() => windowEntries(view.entries, from), [view.entries, from]);
  const windowed = entries.length < view.entries.length;
  const shownFirstSeq = entries[0]?.seq ?? 0;
  const canShowOlder = windowed || hasMoreHistory;
  // Older history: what is in memory above the window first, a page at a time, then the host's.
  const showOlder = useCallback(() => {
    if (windowed) setRenderFrom(revealOlder(view.entries, from));
    else client.loadEarlier(id);
  }, [windowed, view.entries, from, client, id]);
  const pendingJumpKey = jumpSeq && jumpSeq > 0 ? `${id}:${jumpSeq}:${jumpNonce ?? 0}` : undefined;
  const isJumpPending = Boolean(pendingJumpKey && handledJumpRef.current !== pendingJumpKey);
  const draftToolsCount = view.draft.parts.reduce((n, part) => n + (part.type === "tool_call" ? 1 : 0), 0);
  const unsentCount = view.unsent.length;
  const lastCompactionErrorIdRef = useRef(view.compactionError?.id ?? 0);
  useEffect(() => {
    const err = view.compactionError;
    if (!err || err.id <= lastCompactionErrorIdRef.current) return;
    lastCompactionErrorIdRef.current = err.id;
    toast.error(t("chat.organizeMemoryFailed", { error: err.message }));
  }, [view.compactionError, t]);
  useEffect(
    () => () => {
      if (scrollRafRef.current) cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = 0;
      clearTimeout(highlightTimerRef.current);
      scroll.arrive();
    },
    [scroll],
  );
  const reader = useReaderScroll(scrollEl, scroll.takeOver);
  // Keep pinned to bottom when container or live tail resizes, and update jump-to-bottom visibility
  // when streaming grows below the viewport while unpinned in the 80–140px threshold band.
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(() => {
      scroll.follow();
      if (!scroll.following) chromeRef.current?.setAway(awaySince(scroll.dist));
    });
    ro.observe(el);
    if (view.loaded && contentRef.current) ro.observe(contentRef.current);
    return () => ro.disconnect();
  }, [view.loaded, awaySince, scroll]);
  // Opening or closing something in the conversation (a long message, a turn's steps, a tool call) changes it below its
  // own top, as on iOS: the reader goes on from where they clicked instead of being carried to the bottom. Once it has
  // settled, height transitions included, the conversation follows the bottom again only if it still ends there.
  const toggleSeqRef = useRef(0);
  const handleToggleClick = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      const el = box.current;
      if (!el || !scroll.following || !(e.target instanceof Element)) return;
      const toggle = e.target.closest("[aria-expanded]:not([aria-haspopup])");
      if (!toggle || !el.contains(toggle)) return;
      // PROTOTYPE: it opens over what shows, which stays at the bottom where it is (components/TurnWork.tsx).
      if (toggle.hasAttribute("data-opens-up")) return;
      scroll.tell({ type: "toggled" });
      const seq = ++toggleSeqRef.current;
      const scope = toggle.closest(`[${ROW_ID_ATTR}]`) ?? contentRef.current ?? el;
      const settle = () => {
        if (seq !== toggleSeqRef.current) return;
        const { dist } = scroll;
        scroll.tell({ type: "toggleSettled", dist });
        chromeRef.current?.setScrollState(awaySince(dist), el.scrollTop < 48);
      };
      // A frame later React has committed the toggle and any height transition is running.
      requestAnimationFrame(() => {
        const transitions = scope.getAnimations({ subtree: true }).filter((a) => a instanceof CSSTransition);
        void Promise.allSettled(transitions.map((a) => a.finished)).then(() => requestAnimationFrame(settle));
      });
    },
    [awaySince, scroll],
  );
  /** The conversation that goes from an older part of it to its latest messages. */
  const leavingFor = useRef<string>(undefined);
  // Reset transient scroll state on conversation switch before restoring or following bottom.
  useLayoutEffect(() => {
    if (prevId.current === id) return;
    prevId.current = id;
    toggleSeqRef.current += 1;
    leavingFor.current = undefined;
    scroll.open(jumpSeq && jumpSeq > 0 ? "jumping" : placeOnOpening(id));
    chromeRef.current?.reset();
  }, [id, jumpSeq, scroll]);
  // Follow the bottom while pinned (live tail updates, newly settled turns, or exiting anchor mode). A reader scrolled
  // up stays where they are: the browser's scroll anchoring, and AnchorKeeper where it can't, hold their place.
  // biome-ignore lint/correctness/useExhaustiveDependencies: triggers for live tail, new entries, and anchor mode exit
  useLayoutEffect(() => {
    if (!view.loaded) return;
    if (leavingFor.current === id && !view.anchorHasNewer) {
      leavingFor.current = undefined;
      scroll.openAtBottom();
    } else scroll.follow();
  }, [draftToolsCount, unsentCount, view.state.turnStartedAt, view.state.compacting, view.loaded, view.anchorHasNewer, lastSeq]);

  // Show older history before the reader reaches the top: within 1.5 viewports of it, again after each step until
  // they are not (skip while an anchor jump is still pending so prepending doesn't interrupt jump scrolling).
  useEffect(() => {
    if (!canShowOlder || view.loadingHistory || isJumpPending) return;
    const el = box.current;
    if (!el) return;
    if (el.scrollTop < prefetchMargin(el)) showOlder();
  }, [showOlder, canShowOlder, view.loadingHistory, isJumpPending]);

  const scrollToBottom = useCallback(() => {
    // A message still being fetched to jump to is given up.
    if (scroll.place === "jumping") {
      if (pendingJumpKey) handledJumpRef.current = pendingJumpKey;
      client.dropHistoryAround(id);
      // Nor is the place they once left it at gone back to, which only waited for the jump.
      if (restoredIdRef.current !== id) rememberScrollPosition(id, { pinned: true });
      scroll.tell({ type: "staysHere" });
    }
    if (view.anchorHasNewer) {
      // The latest messages are on their way: what is here stays as it is until they take its place.
      scroll.arrive();
      leavingFor.current = id;
      chromeRef.current?.setAway(undefined);
      client.exitAnchorMode(id);
      return;
    }
    reader.forget();
    scroll.toBottom();
    chromeRef.current?.setAway(undefined);
  }, [scroll, reader, client, id, view.anchorHasNewer, pendingJumpKey]);

  useImperativeHandle(conversationRef, () => ({ scrollToBottom }), [scrollToBottom]);
  useEffect(() => offerLatest(id, scrollToBottom), [id, scrollToBottom]);

  const renderFailedFallback = useMemo(() => <div {...stylex.props(sharedStyles.note)}>{t("chat.renderFailed")}</div>, [t]);

  // Tool results are shown on their call's card.
  const results = useMemo(() => {
    const map = new Map<string, ProjectedToolResultEntry>();
    for (const entry of entries) {
      if (entry.kind === "tool_result") {
        map.set(entry.callId, entry);
      }
    }
    return map;
  }, [entries]);

  // Group consecutive assistant entries into turns with stable per-turn `entries` & `results` references
  // so prepending earlier history or appending a new reply never re-renders unchanged turns.
  const { items, turnResults, liveCompactions } = useMemo(() => {
    const out: DisplayItem[] = [];
    // One that came by itself is a step of the turn it came in: the one before it, or before its first reply the next.
    let early: TurnCompaction[] = [];
    for (const entry of entries) {
      switch (entry.kind) {
        case "hidden":
        case "tool_result":
          break;
        case "compaction": {
          const prev = out.at(-1);
          if (entry.asked) out.push({ kind: "compaction", id: entry.id, entry });
          else if (prev?.kind === "assistant") prev.compactions = [...(prev.compactions ?? []), entry];
          else early.push(entry);
          break;
        }
        case "notice":
          out.push({ kind: "notice", id: entry.id, entry });
          break;
        case "trigger":
          out.push({
            kind: "trigger",
            id: entry.id,
            entry,
          });
          break;
        case "user":
          out.push({ kind: "user", id: entry.id, entry });
          early = [];
          break;
        case "assistant": {
          const prev = out[out.length - 1];
          if (prev && prev.kind === "assistant") {
            prev.entries.push(entry);
          } else {
            out.push({ kind: "assistant", id: entry.id, entries: [entry], ...(early.length > 0 ? { compactions: early } : {}) });
            early = [];
          }
          break;
        }
      }
    }
    // Drop assistant turns that have no visible parts, stop, expectingTools, or todo.
    const shown = out.filter((item) => {
      if (item.kind !== "assistant") return true;
      return item.entries.some((e) => e.parts.length > 0 || Boolean(e.stop) || Boolean(e.expectingTools) || Boolean(e.todo));
    });
    const cache = turnCacheRef.current;
    if (turnCacheIdRef.current !== id) {
      turnCacheIdRef.current = id;
      cache.turns.clear();
      placesRef.current.clear();
    }
    const previousTurnIds = rememberedTurnIds(id);
    for (const item of shown) {
      if (item.kind !== "assistant" || previousTurnIds.has(item.id)) continue;
      const kept = item.entries.find((entry) => previousTurnIds.has(entry.id));
      if (kept) item.id = kept.id;
    }
    const filtered: DisplayItem[] = joinWordlessTurns(shown, results, placesRef.current);
    const perTurnResults = new Map<string, ReadonlyMap<string, ProjectedToolResultEntry>>();
    const liveAssistantIds = new Set<string>();
    for (let i = 0; i < filtered.length; i++) {
      const item = filtered[i]!;
      if (item.kind !== "assistant") continue;
      liveAssistantIds.add(item.id);
      const stable = stabilizeTurnSlice(item.id, item.entries, results, cache, item.compactions);
      filtered[i] = { ...item, entries: stable.entries as ProjectedAssistantEntry[], compactions: stable.compactions };
      perTurnResults.set(item.id, stable.results);
    }
    pruneTurnStabilizerCache(cache, liveAssistantIds);
    rememberTurnIds(id, liveAssistantIds);
    return { items: filtered, turnResults: perTurnResults, liveCompactions: early };
  }, [id, entries, results]);

  const hasMessages = items.length > 0;
  // Never staple today's live streaming draft onto an old historical anchor window.
  // Its line in the conversation is stored a moment before the state says that it is over: never both.
  const isCompacting = !view.anchorHasNewer && Boolean(view.state.compacting) && entries.findLast((entry) => entry.kind !== "hidden")?.kind !== "compaction";
  const heldNote = isCompacting ? t("queue.afterCompaction") : view.state.queued ? t("tasks.state.queued") : undefined;
  const retry = view.anchorHasNewer ? undefined : view.state.retry;
  const liveStartedAt = view.state.turnStartedAt;
  const turnGoing = liveStartedAt !== undefined;
  const hasLiveDraft =
    !view.anchorHasNewer && (turnGoing || view.draft.parts.some((part) => part.type !== "tool_call" && part.text.trim() !== "") || Boolean(retry));
  const attachLiveToLastTurn = hasLiveDraft && !sending?.length && items.at(-1)?.kind === "assistant";
  // A message drawn at the tail starts a turn (one sent while a turn runs queues instead): its live line shows with it,
  // so the run starting a moment later changes nothing on screen. One that waits for room says that instead.
  const startsTurn = !view.anchorHasNewer && !hasLiveDraft && !isCompacting && !view.state.queued && Boolean(sending?.some((item) => !item.trigger));
  // The answer gives way to its person's message (src/agent/giving-way.ts). Drawn so from the moment they send it: the
  // thought it breaks off is gone and what comes next is announced below the message, where both will be a moment later.
  const madeWay =
    (turnGoing || startsTurn) &&
    !view.anchorHasNewer &&
    !isCompacting &&
    !retry &&
    !view.draft.parts.some((part) => part.type === "tool_call") &&
    endsAnswer(pendingSteers ?? []);
  // What is announced below their message becomes the live line once the message is stored: one element all the while.
  const [way, setWay] = useState({ made: madeWay, count: 0 });
  if (way.made !== madeWay) setWay({ made: madeWay, count: madeWay ? way.count : way.count + 1 });
  const liveParts = useMemo(() => {
    const { parts } = view.draft;
    // Up to its last words: the thought before them stays.
    return madeWay ? parts.slice(0, parts.findLastIndex((part) => part.type === "text" && part.text.trim() !== "") + 1) : parts;
  }, [madeWay, view.draft]);
  // One that came by itself shows only while something waits on it: a running turn, or a message sent meanwhile.
  const waiting = turnGoing || Boolean(view.draft.dock?.queue.length || view.draft.dock?.handoff.length || sending?.length || pendingSteers?.length);
  // In a turn that goes on it is a step of that.
  const showCompacting = isCompacting && !hasLiveDraft && compactingShows(view.state, longTerm, waiting);
  const overflow = view.state.compactionReason === "overflow";
  const organizing = useMemo(() => (isCompacting && hasLiveDraft ? { overflow } : undefined), [isCompacting, hasLiveDraft, overflow]);
  const showStandaloneLiveTurn = ((hasLiveDraft && !attachLiveToLastTurn) || startsTurn) && !(madeWay && liveParts.length === 0);
  /** The messages sent for a turn while it ran, by their command: a queued one that begins the next turn is not among them. */
  const [steered, setSteered] = useState<ReadonlySet<string>>(new Set());
  if (pendingSteers?.some((item) => !steered.has(item.id))) setSteered(new Set([...steered, ...pendingSteers.map((item) => item.id)]));

  const { answersByTurnId, absorbedAnswersByTurnId, askedQuestionsByUserId, absorbedAnswerIds, absorbedToTurnId, absorbedSendingKeys } = useMemo(
    () => linkTurnDecisions(items, results, sending, Boolean(view.anchorHasNewer), isCompacting),
    [items, results, sending, view.anchorHasNewer, isCompacting],
  );

  const hasVisibleUserSending = Boolean(!view.anchorHasNewer && sending?.some((item) => !absorbedSendingKeys.has(item.key) && !item.trigger));
  const { triggersByTurnId, liveTriggers, absorbedTriggerIds, absorbedTriggerToTurnId } = useMemo(
    () => linkSystemTriggers(items, showStandaloneLiveTurn && !hasVisibleUserSending),
    [items, showStandaloneLiveTurn, hasVisibleUserSending],
  );

  const visibleItems = useMemo(
    () =>
      absorbedAnswerIds.size === 0 && absorbedTriggerIds.size === 0
        ? items
        : items.filter((item) => !absorbedAnswerIds.has(item.id) && !absorbedTriggerIds.has(item.id)),
    [items, absorbedAnswerIds, absorbedTriggerIds],
  );

  // The room above each visible item (rhythm.ts), from the one shown above it; the live tail goes on from the last.
  const { gaps, lastRhythm } = useMemo(() => {
    const hasProse = (turnEntries: readonly ProjectedAssistantEntry[]): boolean =>
      turnEntries.some((entry) => entry.parts.some((part) => part.type === "text" && part.text.trim().length > 0));
    const rhythmOf = (item: DisplayItem): Rhythm | undefined =>
      item.kind === "compaction" || item.kind === "trigger"
        ? "line"
        : item.kind === "notice"
          ? item.entry.notice.kind === "routine_result" || hasOpenRunCard(item.entry)
            ? "assistant"
            : "line"
          : item.kind === "assistant" && absorbedAnswersByTurnId.has(item.id) && !hasProse(item.entries)
            ? "decision"
            : item.kind;
    // With older history still to load, the first item has something above it already: give it that room now, from
    // what is usually there (a reply above the owner's message, the owner's message above a reply), so the page that
    // brings it doesn't grow this row at its top.
    const firstRhythm = visibleItems.map(rhythmOf).find((rhythm) => rhythm !== undefined);
    const next = rhythmChain(canShowOlder && firstRhythm ? (firstRhythm === "user" ? "assistant" : "user") : undefined);
    let last: Rhythm | undefined;
    const out = visibleItems.map((item) => {
      const rhythm = rhythmOf(item);
      if (!rhythm) return 0;
      last = rhythm;
      return next(rhythm);
    });
    return { gaps: out, lastRhythm: last };
  }, [visibleItems, canShowOlder, absorbedAnswersByTurnId]);
  const tailGap = rhythmChain(lastRhythm);
  /** A message the model has not read (sent a moment ago, or a steer waiting its turn): drawn as it will be. */
  const waitingMessage = (itemId: string, entry: ProjectedUserEntry, { note, queued }: { note?: string; queued?: QueuedMessage } = {}) => (
    <EntryBoundary key={itemId} fallback={renderFailedFallback} gap={tailGap("user")}>
      <UserItem entry={entry} client={client} itemId={itemId} pendingNote={note} queued={queued} queuedActions={queuedActions} />
    </EntryBoundary>
  );

  // A message drawn below the turns (sent from here, or one the host holds) is newer than any of them.
  const hasSendingBelow = Boolean(sending?.some((item) => !absorbedSendingKeys.has(item.key)));
  const latestAssistantId = useMemo(() => {
    // A history window with newer entries beyond it has no "latest" turn to say how to go on. Nor does a turn with a
    // message already sent after it: its to-do, quick replies and resting footer go as the message is drawn, not when
    // the run starts a moment later, which would pull the message up under the reader.
    if (hasLiveDraft || view.anchorHasNewer || hasSendingBelow) return undefined;
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i]!;
      if (item.kind === "notice" || item.kind === "compaction") continue;
      if (item.kind !== "assistant") return undefined;
      return item.id;
    }
    return undefined;
  }, [items, hasLiveDraft, view.anchorHasNewer, hasSendingBelow]);

  const pendingAskTurnId = useMemo(() => {
    if (!pendingAskCallId) return undefined;
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i]!;
      if (item.kind !== "assistant") continue;
      if (item.entries.some((e) => e.parts.some((p) => p.type === "tool_call" && p.callId === pendingAskCallId))) {
        return item.id;
      }
    }
    return undefined;
  }, [items, pendingAskCallId]);

  // Kept while the ids stay the same: every dock event brings a new dock, and the rows below are built again with the set.
  const askedKey = (view.draft.dock?.attention ?? [])
    .flatMap((item) => (item.kind === "question" && item.payload.keepsWorking && !item.submitting ? [item.id] : []))
    .join("\n");
  const askedMeanwhile = useMemo<ReadonlySet<string>>(() => new Set(askedKey ? askedKey.split("\n") : []), [askedKey]);

  const mayFold = useCallback(() => scroll.following, [scroll]);

  // Built per history change, not per streamed frame: the settled rows are the same elements across live tokens, so
  // React skips them and only the live turn renders again.
  const { historyRows, liveTurnId, renderLiveRow } = useMemo(() => {
    const lastTurn = visibleItems.findLastIndex(({ kind }) => kind === "assistant");
    const wroteBelow = turnGoing && visibleItems.slice(lastTurn + 1).some((item) => item.kind === "user" && steered.has(item.entry.key ?? ""));
    const renderItem = (item: DisplayItem, idx: number, live?: DraftParts, liveStartedAt?: number, madeWay = false) => {
      if (item.kind === "compaction") {
        return (
          <EntryBoundary key={item.id} fallback={renderFailedFallback} gap={gaps[idx]}>
            <CompactionItem summary={item.entry.summary} client={client} itemId={item.id} />
          </EntryBoundary>
        );
      }
      if (item.kind === "notice") {
        return (
          <NoticeEntryRow
            key={item.id}
            entry={item.entry}
            client={client}
            highlighted={highlightItemId === item.id}
            fallback={renderFailedFallback}
            gap={gaps[idx]}
            onOpenRun={onSelectConversation}
          />
        );
      }
      if (item.kind === "trigger") {
        return (
          <EntryBoundary key={item.id} fallback={renderFailedFallback} gap={gaps[idx]}>
            <StandaloneTriggerLine
              trigger={item.entry}
              details={item.entry.details}
              client={client}
              itemId={item.id}
              highlighted={highlightItemId === item.id}
            />
          </EntryBoundary>
        );
      }
      if (item.kind === "user") {
        return (
          <EntryBoundary key={item.id} fallback={renderFailedFallback} gap={gaps[idx]}>
            <UserItem
              entry={item.entry}
              client={client}
              askedQuestions={askedQuestionsByUserId.get(item.id)}
              itemId={item.id}
              highlighted={highlightItemId === item.id}
              onSelectConversation={onSelectConversation}
            />
          </EntryBoundary>
        );
      }
      const asksHere =
        askedMeanwhile.size > 0 && item.entries.some((entry) => entry.parts.some((part) => part.type === "tool_call" && askedMeanwhile.has(part.callId)));
      return (
        <EntryBoundary key={item.id} fallback={renderFailedFallback} gap={gaps[idx]}>
          <AssistantTurnItem
            speaker={speaker}
            entries={item.entries}
            compactions={item.compactions}
            earlierMs={item.earlierMs}
            results={turnResults.get(item.id) ?? results}
            draftParts={live}
            liveStartedAt={live ? liveStartedAt : undefined}
            streaming={Boolean(live)}
            madeWay={madeWay}
            goesOn={wroteBelow && idx === lastTurn}
            mayFold={mayFold}
            retry={live ? retry : undefined}
            organizing={live ? organizing : undefined}
            isLatest={item.id === latestAssistantId}
            next={item.id === latestAssistantId ? view.draft.dock?.next : undefined}
            onQuickReply={onQuickReply}
            onRetry={onRetry}
            atWindowEdge={view.anchorHasNewer && item === items.at(-1)}
            pendingAskCallId={item.id === pendingAskTurnId ? pendingAskCallId : undefined}
            askedMeanwhile={asksHere ? askedMeanwhile : undefined}
            answeredItems={answersByTurnId.get(item.id)}
            absorbedAnswerItems={absorbedAnswersByTurnId.get(item.id)}
            triggers={triggersByTurnId.get(item.id)}
            onRevealDecision={asksHere || item.id === pendingAskTurnId ? onRevealDecision : undefined}
            client={client}
            onOpenSettings={onOpenSettings}
            itemId={item.id}
            highlighted={highlightItemId === item.id}
            revealSeq={highlightItemId === item.id ? jumpSeq : undefined}
          />
        </EntryBoundary>
      );
    };
    // One element per row, keyed by its item: the live turn keeps its row (and what it mounted) when it settles.
    const row = (item: DisplayItem, idx: number, ...live: [parts?: DraftParts, startedAt?: number, madeWay?: boolean]) => (
      <div key={item.id} data-row-id={item.id} {...stylex.props(styles.messageRow)}>
        {renderItem(item, idx, ...live)}
      </div>
    );
    const liveItem = attachLiveToLastTurn ? visibleItems.at(-1) : undefined;
    const historyItems = liveItem ? visibleItems.slice(0, -1) : visibleItems;
    return {
      historyRows: historyItems.map((item, idx) => row(item, idx)),
      liveTurnId: liveItem?.id,
      renderLiveRow: liveItem
        ? (...live: [parts: DraftParts, startedAt: number | undefined, madeWay: boolean]) => row(liveItem, visibleItems.length - 1, ...live)
        : undefined,
    };
  }, [
    visibleItems,
    items,
    gaps,
    attachLiveToLastTurn,
    turnGoing,
    steered,
    retry,
    organizing,
    mayFold,
    highlightItemId,
    jumpSeq,
    askedQuestionsByUserId,
    answersByTurnId,
    absorbedAnswersByTurnId,
    triggersByTurnId,
    turnResults,
    results,
    latestAssistantId,
    pendingAskTurnId,
    pendingAskCallId,
    askedMeanwhile,
    view.anchorHasNewer,
    view.draft.dock?.next,
    onQuickReply,
    onRetry,
    client,
    renderFailedFallback,
    onSelectConversation,
    onOpenSettings,
    onRevealDecision,
    speaker,
  ]);

  // Put the reader back on the row they were reading (if it is still loaded) or at the bottom, once loaded.
  useLayoutEffect(() => {
    const el = scrollEl;
    if (restoredIdRef.current === id || !view.loaded || !el || isJumpPending) return;
    restoredIdRef.current = id;
    placed.current = true;
    const mem = getRememberedScrollPosition(id);
    const place = mem && !mem.pinned ? { ...mem, anchorId: placesRef.current.get(mem.anchorId) ?? mem.anchorId } : undefined;
    if (place && viewportAnchorShift(el, place) !== undefined) {
      scroll.tell({ type: "staysHere" });
      scroll.hold(() => viewportAnchorShift(el, place) ?? 0);
      seenSeq.current = place.seen ?? lastSeqRef.current;
      chromeRef.current?.setScrollState(awaySince(scroll.dist), el.scrollTop < 48);
      return;
    }
    seenSeq.current = lastSeqRef.current;
    scroll.openAtBottom();
  }, [id, view.loaded, scrollEl, isJumpPending, awaySince, scroll]);

  const galleryCatalog = useMemo(
    () => (client.hasFileProtocol ? extractGalleryCatalog(items, (fileId, opts) => fileResolver.fileUrl(fileId, opts), results) : undefined),
    [client.hasFileProtocol, items, results],
  );

  // Jump-to-message: fetch a window around `jumpSeq` if it is not loaded, glide to its row (or land on it, in a window
  // just fetched), then pulse the highlight.
  useEffect(() => {
    if (!jumpSeq || jumpSeq <= 0) return;
    const jumpKey = `${id}:${jumpSeq}:${jumpNonce ?? 0}`;
    if (handledJumpRef.current === jumpKey) return;
    // Its row may be above the rendered window: render everything loaded, and come back with it mounted.
    if (windowed) {
      setRenderFrom(0);
      return;
    }

    const covered = view.loaded && coversSeq(view.entries, jumpSeq);
    if (!covered) {
      scroll.jumpAsked();
      leavingFor.current = undefined;
      if (fetchingJumpRef.current !== jumpKey) {
        fetchingJumpRef.current = jumpKey;
        const notFound = () => {
          if (fetchingJumpRef.current !== jumpKey) return;
          handledJumpRef.current = jumpKey;
          if (scroll.place === "jumping") scroll.tell({ type: "staysHere" });
        };
        void client
          .loadHistoryAround(id, jumpSeq, 35, 35)
          .then((res) => {
            if (!res || !coversSeq(res.entries, jumpSeq)) notFound();
          })
          .catch(notFound);
      }
      return;
    }

    const rawItemId = findItemIdForSeq(items, jumpSeq);
    if (!rawItemId) {
      handledJumpRef.current = jumpKey;
      scroll.tell({ type: "staysHere" });
      return;
    }
    const itemId = absorbedToTurnId.get(rawItemId) ?? absorbedTriggerToTurnId.get(rawItemId) ?? rawItemId;
    scroll.jumpAsked();
    setHighlightItemId(undefined);
    const findRow = () =>
      box.current?.querySelector<HTMLElement>(`[data-item-id=${JSON.stringify(itemId)}]`) ??
      box.current?.querySelector<HTMLElement>(rowSelector(itemId)) ??
      null;
    const instant = fetchingJumpRef.current === jumpKey;

    // A frame later, so the row has laid out with what loaded around it.
    const raf = requestAnimationFrame(() => {
      // Sent, or asked for the bottom, meanwhile: the jump is given up.
      if (scroll.place !== "jumping") return;
      const row = findRow();
      handledJumpRef.current = jumpKey;
      if (!row) {
        scroll.tell({ type: "staysHere" });
        return;
      }
      restoredIdRef.current = id; // The jump placed the reading position: the restore waiting on it must not move it.
      placed.current = true;
      seenSeq.current = lastSeqRef.current;
      // The reader taking over mid-way ends the jump where they are, without the pulse (or the steps it would open).
      scroll.toRow(row, instant, (interrupted) => {
        chromeRef.current?.setAway(awaySince(scroll.dist));
        if (interrupted) return;
        setHighlightItemId(itemId);
        clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = setTimeout(() => setHighlightItemId(undefined), 1850);
      });
    });
    return () => cancelAnimationFrame(raf);
  }, [client, id, jumpSeq, jumpNonce, view.loaded, view.entries, items, absorbedToTurnId, absorbedTriggerToTurnId, windowed, awaySince, scroll]);

  const scrollPrefetchRef = useRef({ isJumpPending, canShowOlder, loadingHistory: view.loadingHistory, showOlder });
  useLayoutEffect(() => {
    scrollPrefetchRef.current = { isJumpPending, canShowOlder, loadingHistory: view.loadingHistory, showOlder };
  }, [isJumpPending, canShowOlder, view.loadingHistory, showOlder]);

  const handleScroll = useCallback(() => {
    if (scrollRafRef.current) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = 0;
      const el = box.current;
      if (!el) return;
      scroll.scrolled(reader.isReaders());
      chromeRef.current?.setScrollState(awaySince(scroll.dist), el.scrollTop < 48);
      const s = scrollPrefetchRef.current;
      if (!s.isJumpPending && s.canShowOlder && !s.loadingHistory && el.scrollTop < prefetchMargin(el)) s.showOlder();
    });
  }, [reader, awaySince, scroll]);

  return (
    <div {...stylex.props(styles.chatStage)}>
      <div {...stylex.props(styles.messages)} ref={setBoxRef} onScroll={handleScroll} onClickCapture={handleToggleClick} data-chat-scroll="">
        {!view.loaded && serverOff ? (
          <div {...stylex.props(styles.messagesContent)}>
            <div {...stylex.props(styles.chatEmptyState)}>
              <EmptyState bare tall icon={IconBubble2} title={t("chat.paused")} />
            </div>
          </div>
        ) : !view.loaded ? (
          <Loading label={t("chat.loading")} xstyle={styles.chatLoading}>
            {/* Two exchanges of different lengths, the way a conversation opens. */}
            <Skeleton width={220} height={36} radius={14} xstyle={styles.chatLoadingUser} />
            <div {...stylex.props(styles.chatLoadingAssistant)}>
              <Skeleton width="78%" height={12} line />
              <Skeleton width="92%" height={12} line />
              <Skeleton width="54%" height={12} line />
            </div>
            <Skeleton width={160} height={36} radius={14} xstyle={styles.chatLoadingUser} />
            <div {...stylex.props(styles.chatLoadingAssistant)}>
              <Skeleton width="86%" height={12} line />
              <Skeleton width="64%" height={12} line />
            </div>
          </Loading>
        ) : (
          <div {...stylex.props(styles.messagesClip)}>
            <div ref={contentRef} {...stylex.props(styles.messagesContent)}>
              <ConversationExpandProvider key={id} conversationId={id}>
                <ImageGalleryProvider key={id} client={client} catalog={galleryCatalog}>
                  {!hasMessages && !sending?.length && !hasLiveDraft && !isCompacting && view.unsent.length === 0 && empty && (
                    <div {...stylex.props(styles.chatEmptyState)}>
                      {typeof empty === "string" ? <EmptyState bare tall icon={IconBubble2} title={empty} /> : empty}
                    </div>
                  )}
                  {/* Before the rows: leaving, it reads them while they are still in the document. */}
                  <RememberScrollPosition conversationId={id} scrollEl={scrollEl} scroll={scroll} placed={placed} seen={seenSeq} />
                  {(historyRows.length > 0 || renderLiveRow) && (
                    <div {...stylex.props(styles.messageList)}>
                      {renderLiveRow ? [...historyRows, renderLiveRow(liveParts, liveStartedAt, madeWay)] : historyRows}
                    </div>
                  )}
                  {/* After the rows, so they have committed when it puts the reader's place back. */}
                  <AnchorKeeper liveTurnId={liveTurnId} firstSeq={shownFirstSeq} firstRowId={visibleItems[0]?.id} box={box} scroll={scroll} />
                  {!view.anchorHasNewer && view.unsent.length > 0 && (
                    <UnsentStatus
                      messages={view.unsent}
                      gap={tailGap("line")}
                      onRestore={onRestoreUnsent}
                      onDismiss={() =>
                        client.dismissUnsent(
                          id,
                          view.unsent.map((message) => message.id),
                        )
                      }
                    />
                  )}
                  {!view.anchorHasNewer &&
                    sending
                      ?.filter((item) => !absorbedSendingKeys.has(item.key))
                      .map((item) =>
                        item.trigger ? (
                          <EntryBoundary key={`sending-${item.key}`} fallback={renderFailedFallback} gap={tailGap("line")}>
                            <StandaloneTriggerLine trigger={item.trigger} details={item.details} client={client} itemId={`sending-${item.key}`} />
                          </EntryBoundary>
                        ) : (
                          waitingMessage(`sending-${item.key}`, sendingEntry(item), { note: heldNote })
                        ),
                      )}
                  {showStandaloneLiveTurn && (
                    <EntryBoundary key={`live-${way.count}`} fallback={renderFailedFallback} gap={tailGap("assistant")}>
                      <AssistantTurnItem
                        speaker={speaker}
                        entries={EMPTY_ENTRIES}
                        compactions={liveCompactions}
                        results={results}
                        draftParts={liveParts}
                        triggers={liveTriggers.length > 0 ? liveTriggers : undefined}
                        liveStartedAt={liveStartedAt}
                        streaming
                        madeWay={madeWay}
                        mayFold={mayFold}
                        retry={retry}
                        organizing={organizing}
                        isLatest={false}
                        client={client}
                        onOpenSettings={onOpenSettings}
                      />
                    </EntryBoundary>
                  )}
                  {showCompacting && <CompactionStatus gap={tailGap("line")} overflow={overflow} />}
                  {!view.anchorHasNewer && pendingSteers && pendingSteerBubbles({ client, items: pendingSteers, waitingIds, heldNote, render: waitingMessage })}
                  {madeWay && (
                    <EntryBoundary key={`live-${way.count + 1}`} fallback={renderFailedFallback} gap={tailGap("assistant")}>
                      <AssistantTurnItem speaker={speaker} entries={EMPTY_ENTRIES} results={results} streaming isLatest={false} client={client} />
                    </EntryBoundary>
                  )}
                  {!view.anchorHasNewer && view.draft.dock && view.draft.dock.notes.length > 0 && (
                    <>
                      <Gap px={tailGap("line")} />
                      <PendingNotes client={client} conversationId={id} notes={view.draft.dock.notes} onSelectConversation={onSelectConversation} />
                    </>
                  )}
                </ImageGalleryProvider>
              </ConversationExpandProvider>
            </div>
          </div>
        )}
      </div>
      <ConversationScrollChrome
        chromeRef={chromeRef}
        loadingHistory={view.loadingHistory}
        anchorHasNewer={view.anchorHasNewer}
        streaming={turnGoing}
        lastSeq={lastSeq}
        onScrollToBottom={scrollToBottom}
      />
      <QuoteToolbar scrollEl={scrollEl} items={items} />
    </div>
  );
}
