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
import { Tooltip } from "@/components/ui/Tooltip";
import { IconBubble2, IconChevronRightMedium } from "@/icons/central";
import { messageHoverMarker } from "@/theme/markers.stylex";
import { sharedStyles } from "@/theme/shared.styles";
import type { DockNext, ProjectedEntry, RetryStatus } from "../../../../src/protocol.ts";
import { compactCommand } from "../../../../src/shared/compact-command.ts";
import { isLongTermId } from "../../../../src/shared/conversation-ids.ts";
import { humanizeGookoUris } from "../../../../src/shared/gooko-uri.ts";
import type { ConversationView, GookoClient, QueuedMessage } from "../client.ts";
import { ImageGalleryProvider } from "../components/imageGallery.tsx";
import { Markdown } from "../components/Markdown.tsx";
import { TurnEndLine } from "../components/TurnEndLine.tsx";
import { type ProcessStep, TurnProcess } from "../components/TurnProcess.tsx";
import type { AnsweredItem } from "../decisions.ts";
import { fileResolver } from "../files/resolver.ts";
import { coversSeq } from "../historyMerge.ts";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import { copyableMarkdown } from "../markdownBreaks.ts";
import { isShownInTurn, receiptLabel, shownReceipts } from "../receipts.ts";
import { assembleTurnBase, mergeTurnDraft, type RunningTools, runningToolsOf, type TurnSegment, turnStopNote, visibleTurnSegments } from "../turnAssembly.ts";
import { flattenFoldedTimeline, foldTurnSegments } from "../turnFolding.ts";
import { AnchorKeeper } from "./conversation/anchorKeeper.ts";
import { CompactionItem } from "./conversation/CompactionItem.tsx";
import { ConversationScrollChrome, type ScrollChromeHandle } from "./conversation/ConversationScrollChrome.tsx";
import { CompactionStatus, TurnStatus, UnsentStatus } from "./conversation/ConversationStatuses.tsx";
import { conversationStyles as styles } from "./conversation/conversation.styles.ts";
import { linkTurnDecisions } from "./conversation/decisionTimeline.ts";
import { EntryBoundary, Gap } from "./conversation/EntryBoundary.tsx";
import { ConversationExpandProvider, useConversationExpandStore } from "./conversation/expandState.tsx";
import { extractGalleryCatalog } from "./conversation/galleryCatalog.ts";
import { glideToBottom, glideToRow } from "./conversation/glideToBottom.ts";
import { MessageCopy } from "./conversation/MessageCopy.tsx";
import { NoticeEntryRow } from "./conversation/NoticeItem.tsx";
import { PendingNotes } from "./conversation/PendingNotes.tsx";
import { pendingSteerBubbles } from "./conversation/PendingSteerBubbles.tsx";
import { AskPreviewContent, answerTo, DecisionReceipt, ReceiptPreviewContent, receiptIcon } from "./conversation/PreviewCards.tsx";
import { QuoteToolbar } from "./conversation/QuoteToolbar.tsx";
import { quotedSeq } from "./conversation/quoting.ts";
import { initialRenderFrom, revealOlder, windowEntries } from "./conversation/renderWindow.ts";
import { hasOpenRunCard, type Rhythm, rhythmChain } from "./conversation/rhythm.ts";
import {
  getRememberedScrollPosition,
  offerLatest,
  RememberScrollPosition,
  ROW_ID_ATTR,
  restoreViewportAnchor,
  rowSelector,
} from "./conversation/scrollMemory.ts";
import { isOwnWords, type SendingMessage, sendingEntry } from "./conversation/sendingEcho.ts";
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
type ProjectedCompactionEntry = Extract<ProjectedEntry, { readonly kind: "compaction" }>;

const EMPTY_ENTRIES: readonly ProjectedAssistantEntry[] = [];

type DraftParts = ConversationView["draft"]["parts"];

type DisplayItem =
  | { kind: "notice"; id: string; entry: ProjectedNoticeEntry }
  | { kind: "compaction"; id: string; entry: ProjectedCompactionEntry }
  | { kind: "trigger"; id: string; entry: ProjectedTriggerEntry }
  | { kind: "user"; id: string; entry: ProjectedUserEntry }
  | { kind: "assistant"; id: string; entries: ProjectedAssistantEntry[] };

/** The assistant wrote its reply to what is at `idx`: the turn after it, with no message of the person's between. */
function isAnswered(items: readonly DisplayItem[], idx: number): boolean {
  const next = items.slice(idx + 1).find((item) => item.kind === "assistant" || item.kind === "user");
  const last = next?.kind === "assistant" ? next.entries.at(-1) : undefined;
  if (!last || last.stop) return false;
  return last.parts.some((part) => part.type === "text" && part.text.trim()) && !last.parts.some((part) => part.type === "tool_call");
}

/** Memoized assistant turn: merges consecutive assistant entries (tool rounds + final answer) into one cohesive block. */
const AssistantTurnItem = memo(function AssistantTurnItem({
  entries,
  results,
  draftParts,
  streaming,
  madeWay = false,
  goesOn = false,
  retry,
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
  results: ReadonlyMap<string, ProjectedToolResultEntry>;
  /** What is streaming now (`LiveDraft.parts`). */
  draftParts?: DraftParts;
  streaming: boolean;
  /** Its person wrote something, and it is only ending its sentence: what it does next is drawn below their message. */
  madeWay?: boolean;
  /** Its person wrote something, and the turn goes on below that. */
  goesOn?: boolean;
  retry?: RetryStatus;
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
  const base = useMemo(() => assembleTurnBase({ entries, results, runningTools, streaming, triggers }), [entries, results, runningTools, streaming, triggers]);
  // The server sends receipts only in a person's own Gooko.
  const receipts = useMemo(
    () => shownReceipts(base.receipts.filter(isShownInTurn), (projectId) => client.projects.find((p) => p.id === projectId)?.title ?? projectId),
    [base.receipts, client],
  );

  const { segments, assistantText } = useMemo(
    () => mergeTurnDraft(base, { streaming, draftParts, startedAt: liveStartedAt }),
    [base, streaming, draftParts, liveStartedAt],
  );

  const { askedBatches, todo } = base;
  const stopNote = turnStopNote(base, atWindowEdge);

  const { turnFiles } = base;
  // A tool's picture is hidden when the answer's Markdown already embeds it.
  const filteredSegments = useMemo<readonly TurnSegment[]>(() => visibleTurnSegments(base, segments), [base, segments]);

  // What was on screen as its person wrote stays as they had it: it folds when the conversation is opened again.
  const [settled, setSettled] = useState({ streaming, staysOpen: false });
  if (settled.streaming !== streaming) setSettled({ streaming, staysOpen: !streaming && goesOn });
  const open = streaming || settled.staysOpen;
  const folded = useMemo(() => foldTurnSegments(filteredSegments, open), [filteredSegments, open]);
  const foldedSteps = useMemo<readonly ProcessStep[]>(() => flattenFoldedTimeline(folded), [folded]);

  const turnDurationMs = streaming ? undefined : base.turnMs;

  // Each process bar opens on its own; state persists in ConversationExpandProvider across remounts (the conversation
  // left and opened again) and resyncs cleanly if `itemId` or conversation changes.
  const expandStore = useConversationExpandStore();
  const [localOpen, setLocalOpen] = useState<{ scope: string | undefined; map: Readonly<Record<string, boolean>> }>({
    scope: itemId,
    map: {},
  });
  const localMap = localOpen.scope === itemId ? localOpen.map : {};
  const lastProcessSegKey = useMemo(() => {
    for (let i = filteredSegments.length - 1; i >= 0; i--) {
      if (filteredSegments[i]!.kind === "process") return filteredSegments[i]!.key;
    }
    return undefined;
  }, [filteredSegments]);
  const subscribeExpand = useCallback((listener: () => void) => (expandStore && itemId ? expandStore.subscribe(listener) : () => {}), [expandStore, itemId]);
  const processSnapshot = useCallback(() => {
    if (!expandStore || !itemId) return "";
    let sig = `${expandStore.get(`turn:${itemId}:__turn`)}`;
    for (const seg of filteredSegments) {
      if (seg.kind === "process") sig += `,${seg.key}=${expandStore.get(`turn:${itemId}:${seg.key}`)}`;
    }
    return sig;
  }, [expandStore, itemId, filteredSegments]);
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
  useRevealSteps(revealSeq, entries, filteredSegments, folded.folded, setOpen);
  // A card answered in the turn stands where it was asked: what the turn did with the answer comes under it.
  const { answeredInTurn } = base;
  const answeredLast = answeredInTurn.at(-1)?.at === segments.length;
  const receiptBetween = (from: number, to: number) => {
    const cards = answeredInTurn.filter((card) => card.at >= from && card.at <= to);
    if (cards.length === 0) return null;
    return <DecisionReceipt key={cards[0]!.callId} questions={cards.flatMap((card) => card.questions)} answers={cards.flatMap((card) => card.answers)} />;
  };
  const showLiveLoader = streaming && !madeWay && (segments.length === 0 || answeredLast);
  /** The turn waits on that card, rather than going on with what does not depend on it. */
  const heldByAsk = pendingAskCallId !== undefined && !askedMeanwhile?.has(pendingAskCallId);
  const waitingForAnswer = streaming && heldByAsk;
  // The turn waits on the card it asked after writing something: no steps head it, so a line of its own says so.
  const waitingAfterText = waitingForAnswer && filteredSegments.at(-1)?.kind === "text";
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
  const hasVisibleSegments = folded.folded
    ? foldedSteps.length > 0 || Boolean(folded.finalText)
    : filteredSegments.some((seg) => seg.kind === "text" || seg.steps.length > 0);
  if (
    !hasVisibleSegments &&
    !showLiveLoader &&
    receipts.length === 0 &&
    visibleAskedBatches.length === 0 &&
    answeredInTurn.length === 0 &&
    !showAnswersAfter &&
    !stopNote &&
    !(isLatest && (todo || next))
  ) {
    return null;
  }
  let lastTextIdx = -1;
  for (let i = filteredSegments.length - 1; i >= 0; i--) {
    if (filteredSegments[i]!.kind === "text") {
      lastTextIdx = i;
      break;
    }
  }

  return (
    <article
      aria-label={speaker}
      {...stylex.props(styles.msgAssistant, highlighted && styles.msgJumpHighlight, messageHoverMarker)}
      data-ui-message=""
      data-item-id={itemId}
      data-latest={isLatest ? "true" : undefined}
    >
      {folded.folded ? (
        <>
          {foldedSteps.length > 0 && (
            <TurnProcess
              steps={foldedSteps}
              durationMs={turnDurationMs}
              stopped={stoppedInfo}
              unanswered={!folded.finalText || stopNote !== undefined}
              client={client}
              scopeKey={itemId}
              segmentKey="__turn"
              manualOpen={readOpen("__turn") ?? (lastProcessSegKey ? readOpen(lastProcessSegKey) : undefined)}
              onManualOpenChange={handleTurnProcessToggle}
            />
          )}
          {receiptBetween(0, segments.length - 1)}
          {folded.finalText && (
            <Markdown key={folded.finalText.key} client={client} files={folded.finalText.files} finalAnswer>
              {folded.finalText.text}
            </Markdown>
          )}
          {receiptBetween(segments.length, segments.length)}
        </>
      ) : (
        <>
          {filteredSegments.map((seg, i) => {
            if (seg.kind === "process") {
              const isTail = open && i === filteredSegments.length - 1 && !answeredLast;
              const isActiveTail = isTail && streaming && !madeWay;
              return (
                <Fragment key={seg.key}>
                  {receiptBetween(i, i)}
                  <TurnProcess
                    steps={seg.steps}
                    active={isActiveTail}
                    autoOpen={isTail}
                    startedAt={isActiveTail && liveStartedAt !== undefined ? liveStartedAt + base.waitedMs : undefined}
                    activeLabel={isActiveTail && waitingForAnswer ? t("chat.waitingForAnswer") : undefined}
                    scopeKey={itemId}
                    segmentKey={seg.key}
                    manualOpen={readOpen(seg.key)}
                    onManualOpenChange={handleTurnProcessToggle}
                    client={client}
                  />
                </Fragment>
              );
            }
            return (
              <Fragment key={seg.key}>
                {receiptBetween(i, i)}
                <Markdown
                  client={client}
                  streaming={streaming && i === lastTextIdx}
                  files={seg.files}
                  finalAnswer={i === lastTextIdx && i === filteredSegments.length - 1}
                >
                  {seg.text}
                </Markdown>
              </Fragment>
            );
          })}
          {receiptBetween(segments.length, segments.length)}
        </>
      )}
      {(retry || showLiveLoader || waitingAfterText) && <TurnStatus retry={retry} waitingForAnswer={waitingForAnswer} />}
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
          {receipts.map((receipt) => {
            const label = receiptLabel(t, receipt);
            const pill =
              receipt.section && onOpenSettings ? (
                <button
                  key={receipt.key}
                  type="button"
                  {...stylex.props(styles.receiptPill, styles.receiptPillLink)}
                  onClick={() => onOpenSettings(receipt.section!)}
                >
                  <Icon icon={receiptIcon(receipt.kind)} className={stylex.props(styles.receiptPillIcon).className} />
                  <span>{label}</span>
                  <Icon icon={IconChevronRightMedium} size={12} className={stylex.props(styles.receiptPillIcon, styles.receiptPillArrow).className} />
                </button>
              ) : receipt.preview ? (
                <button key={receipt.key} type="button" {...stylex.props(styles.receiptPill, styles.receiptPillPreview)}>
                  <Icon icon={receiptIcon(receipt.kind)} className={stylex.props(styles.receiptPillIcon).className} />
                  <span>{label}</span>
                </button>
              ) : (
                <span key={receipt.key} {...stylex.props(styles.receiptPill)}>
                  <Icon icon={receiptIcon(receipt.kind)} className={stylex.props(styles.receiptPillIcon).className} />
                  <span>{label}</span>
                </span>
              );
            if (receipt.preview) {
              return (
                <HoverCard
                  key={receipt.key}
                  side="top"
                  align="start"
                  offset={8}
                  openDelay={240}
                  closeDelay={180}
                  width={360}
                  xstyle={styles.receiptPreviewCard}
                  content={<ReceiptPreviewContent receipt={receipt} client={client} />}
                >
                  {pill}
                </HoverCard>
              );
            }
            return receipt.detail ? (
              <Tooltip key={receipt.key} content={receipt.detail}>
                {pill}
              </Tooltip>
            ) : (
              pill
            );
          })}
          {showCopy && <MessageCopy text={humanizeGookoUris(copyableMarkdown(copySource), turnFiles)} seq={answerSeq} rest={isLatest ? "dim" : "hidden"} />}
          {turnTimestamp !== undefined && <MessageTimestamp at={turnTimestamp} hoverOnly />}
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
          hasProcess={folded.folded && foldedSteps.length > 0}
          onOpenSettings={client.selfInfo?.user.role !== "member" ? onOpenSettings : undefined}
        />
      )}
      {(showCopy || (turnTimestamp !== undefined && !showAnswersAfter && !answeredLast)) && receipts.length === 0 && visibleAskedBatches.length === 0 && (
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
  // The scroll container, as state for what needs it attached; restoration resets when <Activity> detaches it.
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const setBoxRef = useCallback((node: HTMLDivElement | null) => {
    box.current = node;
    if (!node) restoredIdRef.current = undefined;
    setScrollEl(node);
  }, []);
  const contentRef = useRef<HTMLDivElement>(null);
  const chromeRef = useRef<ScrollChromeHandle>(null);
  const restoredIdRef = useRef<string | undefined>(undefined);
  const [initiallyPinned] = useState(() => (jumpSeq && jumpSeq > 0 ? false : (getRememberedScrollPosition(id)?.pinned ?? true)));
  const pinned = useRef(initiallyPinned);
  const scrollingDown = useRef(false);
  const scrollRafRef = useRef(0);
  const stopGlide = useRef<(() => void) | null>(null);
  // A jump on its way to its row. It outlives the effect that started it (an entry arriving mid-way must not start it
  // over); going to the bottom (the button, a send) gives it up.
  const jumpGlide = useRef<{ readonly key: string; stop: () => void } | null>(null);
  // The reading position was placed (restored, landed at the bottom or by a jump): only then is it worth remembering.
  const placed = useRef(false);
  const prevId = useRef(id);
  const turnCacheIdRef = useRef(id);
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
  const awaySince = useCallback((dist: number) => {
    if (pinned.current) seenSeq.current = lastSeqRef.current;
    return !pinned.current && dist > 140 ? seenSeq.current : undefined;
  }, []);
  useLayoutEffect(() => {
    lastSeqRef.current = lastSeq;
    if (pinned.current) seenSeq.current = lastSeq;
  }, [lastSeq]);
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
      clearTimeout(highlightTimerRef.current);
      stopGlide.current?.();
      stopGlide.current = null;
      jumpGlide.current?.stop();
      jumpGlide.current = null;
    },
    [],
  );
  const isReaderScroll = useReaderScroll(scrollEl);
  // Keep pinned to bottom when container or live tail resizes, and update jump-to-bottom visibility
  // when streaming grows below the viewport while unpinned in the 80–140px threshold band.
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(() => {
      if (pinned.current && !scrollingDown.current) {
        el.scrollTop = el.scrollHeight;
      } else if (!pinned.current && !scrollingDown.current) {
        const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
        chromeRef.current?.setAway(awaySince(dist));
      }
    });
    ro.observe(el);
    if (view.loaded && contentRef.current) ro.observe(contentRef.current);
    return () => ro.disconnect();
  }, [view.loaded, awaySince]);
  // Opening or closing something in the conversation (a long message, a turn's steps, a tool call) changes it below its
  // own top, as on iOS: the reader goes on from where they clicked instead of being carried to the bottom. Once it has
  // settled, height transitions included, the conversation follows the bottom again only if it still ends there.
  const toggleSeqRef = useRef(0);
  const handleToggleClick = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      const el = box.current;
      if (!el || !pinned.current || scrollingDown.current || !(e.target instanceof Element)) return;
      const toggle = e.target.closest("[aria-expanded]:not([aria-haspopup])");
      if (!toggle || !el.contains(toggle)) return;
      pinned.current = false;
      const seq = ++toggleSeqRef.current;
      const scope = toggle.closest(`[${ROW_ID_ATTR}]`) ?? contentRef.current ?? el;
      const settle = () => {
        if (seq !== toggleSeqRef.current) return;
        const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
        if (dist < 80) pinned.current = true;
        chromeRef.current?.setScrollState(awaySince(dist), el.scrollTop < 48);
      };
      // A frame later React has committed the toggle and any height transition is running.
      requestAnimationFrame(() => {
        const transitions = scope.getAnimations({ subtree: true }).filter((a) => a instanceof CSSTransition);
        void Promise.allSettled(transitions.map((a) => a.finished)).then(() => requestAnimationFrame(settle));
      });
    },
    [awaySince],
  );
  // Reset transient scroll/glide state on conversation switch before restoring or following bottom.
  useLayoutEffect(() => {
    if (prevId.current === id) return;
    prevId.current = id;
    const jumping = Boolean(jumpSeq && jumpSeq > 0);
    const mem = jumping ? undefined : getRememberedScrollPosition(id);
    pinned.current = mem ? mem.pinned : !jumping;
    toggleSeqRef.current += 1;
    scrollingDown.current = false;
    stopGlide.current?.();
    stopGlide.current = null;
    chromeRef.current?.reset();
  }, [id, jumpSeq]);
  // Follow the bottom while pinned (live tail updates, newly settled turns, or exiting anchor mode). A reader scrolled
  // up stays where they are: the browser's scroll anchoring, and AnchorKeeper where it can't, hold their place.
  // biome-ignore lint/correctness/useExhaustiveDependencies: triggers for live tail, new entries, and anchor mode exit
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !view.loaded) return;
    if (pinned.current && !scrollingDown.current) el.scrollTop = el.scrollHeight;
  }, [draftToolsCount, unsentCount, view.state.turnStartedAt, view.state.compacting, view.loaded, view.anchorHasNewer, lastSeq]);

  // Show older history before the reader reaches the top: within 1.5 viewports of it, again after each step until
  // they are not (skip while an anchor jump is still pending so prepending doesn't interrupt jump scrolling).
  useEffect(() => {
    if (!canShowOlder || view.loadingHistory || isJumpPending) return;
    const el = box.current;
    if (!el) return;
    if (el.scrollTop < prefetchMargin(el)) showOlder();
  }, [showOlder, canShowOlder, view.loadingHistory, isJumpPending]);

  const giveUpJump = useCallback(() => {
    const jump = jumpGlide.current;
    if (!jump) return;
    jumpGlide.current = null;
    jump.stop();
    handledJumpRef.current = jump.key;
  }, []);

  const cancelScrollingDown = useCallback(() => {
    giveUpJump();
    stopGlide.current?.();
    stopGlide.current = null;
    scrollingDown.current = false;
  }, [giveUpJump]);

  const scrollToBottom = useCallback(() => {
    if (view.anchorHasNewer) {
      // Leaving anchor mode replaces `view.entries` asynchronously; don't start a glide on the old DOM
      // or `scrollingDown.current` will block `useLayoutEffect` from snapping to the fresh tail.
      cancelScrollingDown();
      pinned.current = true;
      chromeRef.current?.setAway(undefined);
      client.exitAnchorMode(id);
      return;
    }
    const el = box.current;
    if (!el) return;
    giveUpJump();
    pinned.current = true;
    chromeRef.current?.setAway(undefined);
    // Already on its way down (a send right after the jump button): the glide in flight follows the new tail too.
    if (scrollingDown.current) return;
    scrollingDown.current = true;
    // Landed, or the reader took over with the wheel or a click: the next scroll event says where they are.
    stopGlide.current = glideToBottom(el, () => {
      stopGlide.current = null;
      scrollingDown.current = false;
    });
  }, [cancelScrollingDown, giveUpJump, client, id, view.anchorHasNewer]);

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
  const { items, turnResults } = useMemo(() => {
    const out: DisplayItem[] = [];
    for (const entry of entries) {
      switch (entry.kind) {
        case "hidden":
        case "tool_result":
          break;
        case "compaction":
          out.push({ kind: "compaction", id: entry.id, entry });
          break;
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
          break;
        case "assistant": {
          const prev = out[out.length - 1];
          if (prev && prev.kind === "assistant") {
            prev.entries.push(entry);
          } else {
            out.push({ kind: "assistant", id: entry.id, entries: [entry] });
          }
          break;
        }
      }
    }
    // Drop assistant turns that have no visible parts, stop, expectingTools, or todo (e.g. a lone `<!--gooko:todo none-->` turn).
    const filtered = out.filter((item) => {
      if (item.kind !== "assistant") return true;
      return item.entries.some((e) => e.parts.length > 0 || Boolean(e.stop) || Boolean(e.expectingTools) || Boolean(e.todo));
    });
    const cache = turnCacheRef.current;
    if (turnCacheIdRef.current !== id) {
      turnCacheIdRef.current = id;
      cache.turns.clear();
    }
    const previousTurnIds = rememberedTurnIds(id);
    for (const item of filtered) {
      if (item.kind !== "assistant" || previousTurnIds.has(item.id)) continue;
      const kept = item.entries.find((entry) => previousTurnIds.has(entry.id));
      if (kept) item.id = kept.id;
    }
    const perTurnResults = new Map<string, ReadonlyMap<string, ProjectedToolResultEntry>>();
    const liveAssistantIds = new Set<string>();
    for (let i = 0; i < filtered.length; i++) {
      const item = filtered[i]!;
      if (item.kind !== "assistant") continue;
      liveAssistantIds.add(item.id);
      const stable = stabilizeTurnSlice(item.id, item.entries, results, cache);
      filtered[i] = { kind: "assistant", id: item.id, entries: stable.entries as ProjectedAssistantEntry[] };
      perTurnResults.set(item.id, stable.results);
    }
    pruneTurnStabilizerCache(cache, liveAssistantIds);
    rememberTurnIds(id, liveAssistantIds);
    return { items: filtered, turnResults: perTurnResults };
  }, [id, entries, results]);

  const hasMessages = items.length > 0;
  // Never staple today's live streaming draft onto an old historical anchor window.
  const isCompacting = !view.anchorHasNewer && Boolean(view.state.compacting);
  const heldNote = isCompacting ? t("queue.afterCompaction") : undefined;
  const retry = view.anchorHasNewer ? undefined : view.state.retry;
  const liveStartedAt = view.state.turnStartedAt;
  const turnGoing = liveStartedAt !== undefined;
  const hasLiveDraft =
    !view.anchorHasNewer && (turnGoing || view.draft.parts.some((part) => part.type !== "tool_call" && part.text.trim() !== "") || Boolean(retry));
  const attachLiveToLastTurn = hasLiveDraft && !sending?.length && items.at(-1)?.kind === "assistant";
  // A message drawn at the tail starts a turn (one sent while a turn runs queues instead): its live line shows with it,
  // so the run starting a moment later changes nothing on screen.
  const startsTurn = !view.anchorHasNewer && !hasLiveDraft && !isCompacting && Boolean(sending?.some((item) => !item.trigger));
  // The answer gives way to its person's message (src/agent/giving-way.ts). Drawn so from the moment they send it: the
  // thought it breaks off is gone and what comes next is announced below the message, where both will be a moment later.
  const madeWay =
    (turnGoing || startsTurn) &&
    !view.anchorHasNewer &&
    !isCompacting &&
    !retry &&
    !view.draft.parts.some((part) => part.type === "tool_call") &&
    Boolean(pendingSteers?.some((item) => isOwnWords(item) && !compactCommand(item.text)));
  // What is announced below their message becomes the live line once the message is stored: one element all the while.
  const [way, setWay] = useState({ made: madeWay, count: 0 });
  if (way.made !== madeWay) setWay({ made: madeWay, count: madeWay ? way.count : way.count + 1 });
  const liveParts = useMemo(() => {
    const { parts } = view.draft;
    // Up to its last words: the thought before them stays.
    return madeWay ? parts.slice(0, parts.findLastIndex((part) => part.type === "text" && part.text.trim() !== "") + 1) : parts;
  }, [madeWay, view.draft]);
  // Shown in a long-term conversation only while something waits on it: a running turn, or a message sent meanwhile.
  const waiting = turnGoing || Boolean(view.draft.dock?.queue.length || view.draft.dock?.handoff.length || sending?.length || pendingSteers?.length);
  const showCompacting = isCompacting && !retry && (!longTerm || waiting);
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
    () => linkSystemTriggers(items, showStandaloneLiveTurn && !hasVisibleUserSending && (!isCompacting || Boolean(retry))),
    [items, showStandaloneLiveTurn, hasVisibleUserSending, isCompacting, retry],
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
            answered={isAnswered(visibleItems, idx)}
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
            results={turnResults.get(item.id) ?? results}
            draftParts={live}
            liveStartedAt={live ? liveStartedAt : undefined}
            streaming={Boolean(live)}
            madeWay={madeWay}
            goesOn={wroteBelow && idx === lastTurn}
            retry={live ? retry : undefined}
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
    if (mem && !mem.pinned && restoreViewportAnchor(el, mem)) {
      pinned.current = false;
      seenSeq.current = mem.seen ?? lastSeqRef.current;
      const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
      chromeRef.current?.setScrollState(awaySince(dist), el.scrollTop < 48);
      return;
    }
    pinned.current = true;
    seenSeq.current = lastSeqRef.current;
    el.scrollTop = el.scrollHeight;
  }, [id, view.loaded, scrollEl, isJumpPending, awaySince]);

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
    // On its way already: it aims at its row again every frame.
    if (jumpGlide.current?.key === jumpKey) return;
    jumpGlide.current?.stop();
    jumpGlide.current = null;
    // Its row may be above the rendered window: render everything loaded, and come back with it mounted.
    if (windowed) {
      setRenderFrom(0);
      return;
    }

    const covered = view.loaded && coversSeq(view.entries, jumpSeq);
    if (!covered) {
      pinned.current = false;
      if (fetchingJumpRef.current !== jumpKey) {
        fetchingJumpRef.current = jumpKey;
        void client
          .loadHistoryAround(id, jumpSeq, 35, 35)
          .then((res) => {
            if (fetchingJumpRef.current !== jumpKey) return;
            if (!res || !coversSeq(res.entries, jumpSeq)) handledJumpRef.current = jumpKey;
          })
          .catch(() => {
            if (fetchingJumpRef.current === jumpKey) handledJumpRef.current = jumpKey;
          });
      }
      return;
    }

    const rawItemId = findItemIdForSeq(items, jumpSeq);
    if (!rawItemId) return;
    const itemId = absorbedToTurnId.get(rawItemId) ?? absorbedTriggerToTurnId.get(rawItemId) ?? rawItemId;
    pinned.current = false;
    setHighlightItemId(undefined);
    const findRow = () =>
      box.current?.querySelector<HTMLElement>(`[data-item-id=${JSON.stringify(itemId)}]`) ??
      box.current?.querySelector<HTMLElement>(rowSelector(itemId)) ??
      null;
    const instant = fetchingJumpRef.current === jumpKey;

    // The reader taking over mid-way ends the jump where they are, without the pulse (or the steps it would open).
    const commitHighlight = (el: HTMLDivElement, interrupted: boolean) => {
      handledJumpRef.current = jumpKey;
      restoredIdRef.current = id; // The jump placed the reading position: the restore waiting on it must not move it.
      placed.current = true;
      seenSeq.current = lastSeqRef.current;
      chromeRef.current?.setAway(awaySince(el.scrollHeight - el.scrollTop - el.clientHeight));
      if (interrupted) return;
      setHighlightItemId(itemId);
      clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = setTimeout(() => setHighlightItemId(undefined), 1850);
    };

    // A frame later, so the row has laid out with what loaded around it.
    const raf = requestAnimationFrame(() => {
      const el = box.current;
      if (!el || !findRow()) return;
      stopGlide.current?.();
      stopGlide.current = null;
      scrollingDown.current = false;
      const glide = { key: jumpKey, stop: () => {} };
      jumpGlide.current = glide;
      // When it lands at once (`instant`), this has run before `glide.stop` is set: nothing is left to stop.
      glide.stop = glideToRow(el, findRow, instant, (interrupted) => {
        if (jumpGlide.current === glide) jumpGlide.current = null;
        const cur = box.current;
        if (cur) commitHighlight(cur, interrupted);
      });
    });
    return () => cancelAnimationFrame(raf);
  }, [client, id, jumpSeq, jumpNonce, view.loaded, view.entries, items, absorbedToTurnId, absorbedTriggerToTurnId, windowed, awaySince]);

  const scrollPrefetchRef = useRef({ isJumpPending, canShowOlder, loadingHistory: view.loadingHistory, showOlder });
  useLayoutEffect(() => {
    scrollPrefetchRef.current = { isJumpPending, canShowOlder, loadingHistory: view.loadingHistory, showOlder };
  }, [isJumpPending, canShowOlder, view.loadingHistory, showOlder]);

  const lastTop = useRef(0);
  const handleScroll = useCallback(() => {
    if (scrollRafRef.current) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = 0;
      const el = box.current;
      if (!el) return;
      const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
      const moved = el.scrollTop - lastTop.current;
      lastTop.current = el.scrollTop;
      // Gliding (to the bottom, or up to a jump's row from near it): where it is going decides, not where it is.
      if (scrollingDown.current || jumpGlide.current) return;
      // Only the reader scrolling up leaves the bottom: a row growing (an image arriving, a block highlighted) puts it
      // far from the end a moment before the resize observer follows. They leave with the first pixel: while steps fold
      // the observer follows on every frame, and would undo a scroll that has to get some way first.
      if (isReaderScroll() && (moved < 0 || dist >= 80)) pinned.current = dist <= 1;
      else if (dist <= 1 || (moved > 0 && dist < 80)) pinned.current = true;
      chromeRef.current?.setScrollState(awaySince(dist), el.scrollTop < 48);
      const s = scrollPrefetchRef.current;
      if (!s.isJumpPending && s.canShowOlder && !s.loadingHistory && el.scrollTop < prefetchMargin(el)) s.showOlder();
    });
  }, [isReaderScroll, awaySince]);

  return (
    <div {...stylex.props(styles.chatStage)}>
      <div {...stylex.props(styles.messages)} ref={setBoxRef} onScroll={handleScroll} onClickCapture={handleToggleClick} data-chat-scroll="">
        {!view.loaded && serverOff ? (
          <div {...stylex.props(styles.chatEmptyState)}>
            <EmptyState bare tall icon={IconBubble2} title={t("chat.paused")} />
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
          <div ref={contentRef} {...stylex.props(styles.messagesContent)}>
            <ConversationExpandProvider key={id} conversationId={id}>
              <ImageGalleryProvider key={id} client={client} catalog={galleryCatalog}>
                {!hasMessages && !sending?.length && !hasLiveDraft && !isCompacting && view.unsent.length === 0 && empty && (
                  <div {...stylex.props(styles.chatEmptyState)}>
                    {typeof empty === "string" ? <EmptyState bare tall icon={IconBubble2} title={empty} /> : empty}
                  </div>
                )}
                {/* Before the rows: leaving, it reads them while they are still in the document. */}
                <RememberScrollPosition conversationId={id} scrollEl={scrollEl} pinned={pinned} placed={placed} seen={seenSeq} />
                {(historyRows.length > 0 || renderLiveRow) && (
                  <div {...stylex.props(styles.messageList)}>
                    {renderLiveRow ? [...historyRows, renderLiveRow(liveParts, liveStartedAt, madeWay)] : historyRows}
                  </div>
                )}
                {/* After the rows, so they have committed when it puts the reader's place back. */}
                <AnchorKeeper liveTurnId={liveTurnId} firstSeq={shownFirstSeq} firstRowId={visibleItems[0]?.id} box={box} pinned={pinned} />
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
                {showStandaloneLiveTurn && (!isCompacting || retry) && (
                  <EntryBoundary key={`live-${way.count}`} fallback={renderFailedFallback} gap={tailGap("assistant")}>
                    <AssistantTurnItem
                      speaker={speaker}
                      entries={EMPTY_ENTRIES}
                      results={results}
                      draftParts={liveParts}
                      triggers={liveTriggers.length > 0 ? liveTriggers : undefined}
                      liveStartedAt={liveStartedAt}
                      streaming
                      madeWay={madeWay}
                      retry={retry}
                      isLatest={false}
                      client={client}
                      onOpenSettings={onOpenSettings}
                    />
                  </EntryBoundary>
                )}
                {showCompacting && <CompactionStatus gap={tailGap("assistant")} overflow={view.state.compactionReason === "overflow"} />}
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
