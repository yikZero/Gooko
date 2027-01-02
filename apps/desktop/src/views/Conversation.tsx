// One conversation rendered from Pi's session entries: user messages, grouped assistant turns (unified collapsible
// thinking + tool process bars, Streamdown answers, deduplicated tool images, receipts), Gooko's notes, and hover actions.

import * as stylex from "@stylexjs/stylex";
import {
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
import { IconBubble2 } from "@/icons/central";
import { messageHoverMarker } from "@/theme/markers.stylex";
import { sharedStyles } from "@/theme/shared.styles";
import type { DockNext, ProjectedEntry } from "../../../../src/protocol.ts";
import { isLongTermId } from "../../../../src/shared/conversation-ids.ts";
import { humanizeGookoUris } from "../../../../src/shared/gooko-uri.ts";
import type { LiveTurn } from "../../../../src/shared/live-turn.ts";
import { type ConversationView, type GookoClient, isAtWork, isOrganizing, type QueuedMessage, useClient } from "../client.ts";
import { ImageGalleryProvider } from "../components/imageGallery.tsx";
import { TurnEndLine } from "../components/TurnEndLine.tsx";
import { type TurnCard, TurnWork } from "../components/TurnWork.tsx";
import type { AnsweredItem } from "../decisions.ts";
import { fileResolver } from "../files/resolver.ts";
import { coversSeq } from "../historyMerge.ts";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import { copyableMarkdown } from "../markdownBreaks.ts";
import { isShownInTurn, shownReceipts } from "../receipts.ts";
import { sameValues, useSame } from "../sameRows.ts";
import { assembleTurnBase, type TurnCompaction, type TurnSegment, type TurnStop, visibleTurnSegments, withWritten } from "../turnAssembly.ts";
import { foldedTurn, turnsGoingOn, workGroups } from "../turnWork.ts";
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
import { createTurnStabilizerCache, pruneTurnStabilizerCache, RowKeys, stabilizeTurnSlice } from "./conversation/turnMemo.ts";
import { MessageTimestamp, type QueuedActions, UserItem } from "./conversation/UserItem.tsx";
import { useFolded } from "./conversation/useFolded.ts";
import { useReaderScroll } from "./conversation/useReaderScroll.ts";
import { useRevealSteps } from "./conversation/useRevealSteps.ts";
import type { SettingsSection } from "./Sidebar.tsx";

type ProjectedAssistantEntry = Extract<ProjectedEntry, { readonly kind: "assistant" }>;
type ProjectedToolResultEntry = Extract<ProjectedEntry, { readonly kind: "tool_result" }>;
type ProjectedUserEntry = Extract<ProjectedEntry, { readonly kind: "user" }>;
type ProjectedNoticeEntry = Extract<ProjectedEntry, { readonly kind: "notice" }>;

/** Not the id of its turn itself: that is the message's that began it, which has a row too. */
const turnRowId = (turn: string) => `turn:${turn}`;
const EMPTY_ENTRIES: readonly ProjectedAssistantEntry[] = [];
/** A turn from here that the server does not have yet. */
const TO_BEGIN: LiveTurn = { clock: { ms: 0 }, now: { is: "starting", since: 0 }, steps: {} };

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
  live,
  madeWay = false,
  goesOn = false,
  scroll,
  isLatest,
  atWindowEdge = false,
  pendingAskCallId,
  askedMeanwhile,
  answeredItems,
  absorbedAnswerItems,
  triggers,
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
  /** The turn as the server has it, while it goes on. */
  live?: LiveTurn;
  /** Its person wrote something, and it is only ending its sentence: what it does next is drawn below their message. */
  madeWay?: boolean;
  /** Its person wrote something, and the run goes on below that: it folds with the rest of it. */
  goesOn?: boolean;
  scroll: ChatScroll;
  isLatest: boolean;
  /** The last turn of a history window with newer entries not loaded. */
  atWindowEdge?: boolean;
  pendingAskCallId?: string;
  /** The cards the agent goes on without that still wait for an answer; only where this turn asked one. */
  askedMeanwhile?: ReadonlySet<string>;
  answeredItems?: readonly AnsweredItem[];
  absorbedAnswerItems?: readonly AnsweredItem[];
  triggers?: readonly TriggerTimelineItem[];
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

  // The stored part, apart from the letters that come (turnAssembly.ts).
  const steps = live?.steps;
  const base = useMemo(() => assembleTurnBase({ entries, results, steps, triggers, compactions }), [entries, results, steps, triggers, compactions]);
  // The server sends receipts only in a person's own Gooko.
  const projects = useClient(client, () => client.projects);
  const receipts = useMemo(
    () => shownReceipts(base.receipts.filter(isShownInTurn), (projectId) => projects.find((p) => p.id === projectId)?.title ?? projectId),
    [base.receipts, projects],
  );

  const isMember = useClient(client, () => client.selfInfo?.user.role === "member");

  const parts = live?.answer?.parts;
  const segments = useMemo(() => withWritten(base, parts), [base, parts]);

  const { askedBatches, todo, turnFiles } = base;
  // At the end of a history window the next entries (a tool's result) are not loaded: nothing was broken off there.
  const stopNote = live || (atWindowEdge && base.stopNote?.kind === "cut") ? undefined : base.stopNote;
  // A tool's picture is hidden when the answer's Markdown already embeds it.
  const filteredSegments = useMemo<readonly TurnSegment[]>(() => visibleTurnSegments(base, segments), [base, segments]);

  // Where the latest one broke off is what its person goes on from: it folds once they do.
  const isFolded = useFolded(!live && !goesOn && !(stopNote && isLatest), scroll);
  const turnFold = useMemo(() => foldedTurn(workGroups(filteredSegments), base.reply, stopNote !== undefined), [filteredSegments, base.reply, stopNote]);
  const turnDurationMs = base.turnMs === undefined ? undefined : base.turnMs + earlierMs;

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
  const setTurnOpen = useCallback((open: boolean) => writeOpen("__turn", open), [writeOpen]);
  useRevealSteps(revealSeq, entries, filteredSegments, setOpen);
  // A card answered in the turn stands where it was asked: what the turn did with the answer comes under it.
  const { answeredInTurn } = base;
  const answeredLast = answeredInTurn.at(-1)?.at === segments.length;
  const turnCards = useMemo<readonly TurnCard[]>(
    () =>
      // Asked one right after the other, they are one receipt.
      [...Map.groupBy(answeredInTurn, (card) => card.at)].map(([at, cards]) => ({
        key: cards[0]!.callId,
        at,
        node: <DecisionReceipt questions={cards.flatMap((card) => card.questions)} answers={cards.flatMap((card) => card.answers)} />,
      })),
    [answeredInTurn],
  );
  const isWorking = live !== undefined && !madeWay;
  /** The turn waits on that card, rather than going on with what does not depend on it. */
  const heldByAsk = pendingAskCallId !== undefined && !askedMeanwhile?.has(pendingAskCallId);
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
  const copySource = filteredSegments
    .flatMap((seg) => (seg.kind === "text" && (!turnFold.hasWork || seg.key === turnFold.kept) ? [seg.text] : []))
    .join("\n\n");
  const showCopy = !live && Boolean(copySource.trim());
  const answerSeq = showCopy ? quotedSeq({ entries }) : undefined;
  const turnTimestamp = live ? undefined : base.repliedAt;
  if (
    !live &&
    !turnFold.hasWork &&
    !filteredSegments.some((seg) => seg.kind === "text") &&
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
      <TurnWork
        segments={filteredSegments}
        cards={turnCards}
        live={live}
        isWorking={isWorking}
        folded={isFolded ? turnFold : undefined}
        durationMs={isWorking ? undefined : turnDurationMs}
        // The latest one says it in the line under it (TurnEndLine).
        broken={stopNote && !isLatest ? stoppedWords(stopNote, t) : undefined}
        unanswered={!live && (!turnFold.answered || stopNote !== undefined)}
        open={readOpen("__turn") ?? false}
        onOpenChange={setTurnOpen}
        client={client}
        scopeKey={itemId}
      />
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
      {!live && (
        <TurnEndLine
          stop={stopNote}
          todo={todo}
          latest={isLatest}
          replies={next?.replies}
          repliesXstyle={styles.msgReplies}
          onReply={next && onQuickReply ? (label) => onQuickReply(label, next.callId) : undefined}
          onRetry={onRetry}
          hasProcess={turnFold.hasWork}
          onOpenSettings={isMember ? undefined : onOpenSettings}
        />
      )}
      {(showCopy || (turnTimestamp !== undefined && !showAnswersAfter && !answeredLast)) && (
        <div {...stylex.props(styles.msgAssistantFooter, isLatest && styles.msgAssistantFooterLatest)}>
          {showCopy && <MessageCopy text={humanizeGookoUris(copyableMarkdown(copySource), turnFiles)} seq={answerSeq} rest={isLatest ? "dim" : "hidden"} />}
          {turnTimestamp !== undefined && <MessageTimestamp at={turnTimestamp} hoverOnly={isLatest} />}
        </div>
      )}
    </article>
  );
});

/** How an earlier turn that did not finish ended, in its head. What failed says so in a line of its own. */
function stoppedWords(stop: TurnStop, t: ReturnType<typeof useT>): string | undefined {
  if (stop.kind === "error") return undefined;
  return t(stop.kind === "aborted" ? "chat.stoppedShort" : stop.kind === "length" ? "chat.truncatedShort" : "chat.cutShort");
}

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
  const rowKeysRef = useRef(new RowKeys());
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
  const unsentCount = view.unsent.length;
  const { organizeFailed } = view.state;
  const knownFailure = useRef<{ readonly of: string; readonly at: number | undefined }>(undefined);
  useEffect(() => {
    if (!view.loaded) return;
    const known = knownFailure.current;
    knownFailure.current = { of: id, at: organizeFailed?.at };
    // One from before it was opened is no news.
    if (known?.of === id && organizeFailed && organizeFailed.at !== known.at) toast.error(t("chat.organizeMemoryFailed", { error: organizeFailed.message }));
  }, [id, view.loaded, organizeFailed, t]);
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
      // What is thought right now is read from its end, as the conversation is.
      if (toggle.hasAttribute("data-stays-short")) return;
      scroll.tell({ type: "toggled" });
      scroll.anchored = false;
      const seq = ++toggleSeqRef.current;
      const scope = toggle.closest(`[${ROW_ID_ATTR}]`) ?? contentRef.current ?? el;
      const settle = () => {
        if (seq !== toggleSeqRef.current) return;
        scroll.anchored = true;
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
  }, [unsentCount, view.turn?.id, view.turn === undefined, view.loaded, view.anchorHasNewer, lastSeq]);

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
    const named = new Set<string>();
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
          // What woke it for another turn may be nothing that is shown.
          if (prev?.kind === "assistant" && prev.entries.at(-1)!.turn === entry.turn) {
            prev.entries.push(entry);
          } else {
            // By its turn, which it has before any of it is stored, and which an older page does not change.
            const { turn } = entry;
            const isFirst = turn !== undefined && !named.has(turn);
            if (isFirst) named.add(turn);
            out.push({ kind: "assistant", id: isFirst ? turnRowId(turn) : entry.id, entries: [entry], ...(early.length > 0 ? { compactions: early } : {}) });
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
      rowKeysRef.current = new RowKeys();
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
    return { items: filtered, turnResults: perTurnResults, liveCompactions: early };
  }, [id, entries, results]);

  const hasMessages = items.length > 0;
  /** The turn that goes on, unless an older part of the conversation is shown. */
  const live = !view.anchorHasNewer && isAtWork(view) ? view.turn : undefined;
  const isCompacting = !view.anchorHasNewer && isOrganizing(view);
  const isQueued = live?.now.is === "starting" && live.now.queued === true;
  const heldNote = isCompacting ? t("queue.afterCompaction") : isQueued ? t("tasks.state.queued") : undefined;
  const liveId = live?.id;
  const isLiveItem = (item: DisplayItem) => item.kind === "assistant" && liveId !== undefined && item.entries.at(-1)!.turn === liveId;
  const hasLiveRow = items.some(isLiveItem);
  // A message drawn at the tail starts a turn (one sent while a turn runs queues instead): its live line shows with it,
  // so the run starting a moment later changes nothing on screen. One that waits for room says that instead.
  const startsTurn = !view.anchorHasNewer && !live && !isCompacting && Boolean(sending?.some((item) => !item.trigger));
  // The answer gives way to its person's message (src/agent/giving-way.ts). Drawn so from the moment they send it: the
  // thought it breaks off is gone and what comes next is announced below the message, where both will be a moment later.
  const madeWay =
    (startsTurn || (live !== undefined && !isQueued && !isCompacting && live.now.is !== "retrying" && Object.keys(live.steps).length === 0)) &&
    endsAnswer(pendingSteers ?? []);
  const drawnLive = useMemo(() => {
    if (!madeWay || !live?.answer) return live;
    // Up to its last words: the thought before them stays.
    const { at, parts } = live.answer;
    return { ...live, answer: { at, parts: parts.slice(0, parts.findLastIndex(({ type }) => type === "text") + 1) } };
  }, [madeWay, live]);
  /** It has nothing stored yet, and a row all the same. */
  const isLiveAlone = live?.id !== undefined && !hasLiveRow && !isQueued && !(madeWay && !drawnLive?.answer?.parts.length);
  /** So has one that is still to begin. */
  const isToBegin = startsTurn || madeWay || (live !== undefined && live.id === undefined && !isQueued);
  const rowKeys = rowKeysRef.current;
  rowKeys.take(live?.id === undefined ? undefined : turnRowId(live.id), isToBegin);
  // One that came by itself shows only while something waits on it: a running turn, or a message sent meanwhile.
  const waiting = Boolean(view.dock?.queue.length || view.dock?.handoff.length || sending?.length || pendingSteers?.length);
  // In a turn that goes on it is a step of that.
  const showCompacting = isCompacting && !live && compactingShows(view, longTerm, waiting);

  const { absorbedAnswerIds, absorbedToTurnId, absorbedSendingKeys, ...decisions } = useMemo(
    () => linkTurnDecisions(items, results, sending, Boolean(view.anchorHasNewer), isCompacting),
    [items, results, sending, view.anchorHasNewer, isCompacting],
  );

  const hasVisibleUserSending = Boolean(!view.anchorHasNewer && sending?.some((item) => !absorbedSendingKeys.has(item.key) && !item.trigger));
  const { liveTriggers, absorbedTriggerIds, absorbedTriggerToTurnId, ...links } = useMemo(
    () => linkSystemTriggers(items, (isLiveAlone || (isToBegin && !madeWay)) && !hasVisibleUserSending),
    [items, isLiveAlone, isToBegin, madeWay, hasVisibleUserSending],
  );
  // Put together anew with everything stored: a turn is drawn again only when its own changed.
  const answersByTurnId = useSame(decisions.answersByTurnId, sameValues);
  const absorbedAnswersByTurnId = useSame(decisions.absorbedAnswersByTurnId, sameValues);
  const askedQuestionsByUserId = useSame(decisions.askedQuestionsByUserId, sameValues);
  const triggersByTurnId = useSame(links.triggersByTurnId, sameValues);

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
    <div key={itemId} {...stylex.props(styles.messageRow)}>
      <EntryBoundary fallback={renderFailedFallback} gap={tailGap("user")}>
        <UserItem entry={entry} client={client} itemId={itemId} pendingNote={note} queued={queued} queuedActions={queuedActions} />
      </EntryBoundary>
    </div>
  );

  // A message drawn below the turns (sent from here, or one the host holds) is newer than any of them.
  const hasSendingBelow = Boolean(sending?.some((item) => !absorbedSendingKeys.has(item.key)));
  const isGoing = live !== undefined;
  const latestAssistantId = useMemo(() => {
    // A history window with newer entries beyond it has no "latest" turn to say how to go on. Nor does a turn with a
    // message already sent after it: its to-do, quick replies and resting footer go as the message is drawn, not when
    // the run starts a moment later, which would pull the message up under the reader.
    if (isGoing || view.anchorHasNewer || hasSendingBelow) return undefined;
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i]!;
      if (item.kind === "notice" || item.kind === "compaction") continue;
      if (item.kind !== "assistant") return undefined;
      return item.id;
    }
    return undefined;
  }, [items, isGoing, view.anchorHasNewer, hasSendingBelow]);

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
  const askedKey = (view.dock?.attention ?? [])
    .flatMap((item) => (item.kind === "question" && item.payload.keepsWorking && !item.submitting ? [item.id] : []))
    .join("\n");
  const askedMeanwhile = useMemo<ReadonlySet<string>>(() => new Set(askedKey ? askedKey.split("\n") : []), [askedKey]);

  const liveRowAt = hasLiveRow ? visibleItems.findLastIndex(isLiveItem) : -1;
  const runAfter = live?.after;
  const goingOn = useMemo(
    () =>
      turnsGoingOn(
        visibleItems.flatMap((item) => (item.kind === "assistant" ? [{ id: item.id, last: item.entries.at(-1)! }] : [])),
        { id: liveId, after: runAfter },
      ),
    [runAfter, liveId, visibleItems],
  );

  // Built per history change, not per streamed frame: the settled rows are the same elements across live tokens, so
  // React skips them and only the live turn renders again.
  const { historyRows, renderLiveRow } = useMemo(() => {
    const renderItem = (item: DisplayItem, idx: number, live?: LiveTurn, madeWay = false) => {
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
        <EntryBoundary fallback={renderFailedFallback} gap={gaps[idx]}>
          <AssistantTurnItem
            speaker={speaker}
            entries={item.entries}
            compactions={item.compactions}
            earlierMs={item.earlierMs}
            results={turnResults.get(item.id) ?? results}
            live={live}
            madeWay={madeWay}
            goesOn={live === undefined && goingOn.has(item.id)}
            scroll={scroll}
            isLatest={item.id === latestAssistantId}
            next={item.id === latestAssistantId ? view.dock?.next : undefined}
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
    // One element per row, keyed by its turn: the live turn keeps its row (and what it mounted) when it settles.
    const row = (item: DisplayItem, idx: number, live?: LiveTurn, madeWay?: boolean) => (
      <div key={rowKeys.of(item.id)} data-row-id={item.id} {...stylex.props(styles.messageRow)}>
        {renderItem(item, idx, live, madeWay)}
      </div>
    );
    const liveItem = visibleItems[liveRowAt];
    return {
      historyRows: visibleItems.map((item, idx) => (idx === liveRowAt ? undefined : row(item, idx))),
      renderLiveRow: liveItem ? (live: LiveTurn, madeWay: boolean) => row(liveItem, liveRowAt, live, madeWay) : undefined,
    };
  }, [
    visibleItems,
    items,
    gaps,
    rowKeys,
    liveRowAt,
    goingOn,
    scroll,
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
    view.dock?.next,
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

  /** A turn with nothing stored yet, `key` its row. `isNext`: what began the one that goes on is not its own. */
  const newTurn = (key: string, turn: LiveTurn, { madeWay = false, isNext = false } = {}) => {
    const rowId = turn.id === undefined ? undefined : turnRowId(turn.id);
    return (
      <div key={key} data-row-id={rowId} {...stylex.props(styles.messageRow)}>
        <EntryBoundary fallback={renderFailedFallback} gap={tailGap("assistant")}>
          <AssistantTurnItem
            speaker={speaker}
            entries={EMPTY_ENTRIES}
            compactions={isNext ? undefined : liveCompactions}
            results={results}
            live={turn}
            madeWay={madeWay}
            triggers={liveTriggers.length > 0 && !isNext ? liveTriggers : undefined}
            scroll={scroll}
            isLatest={false}
            client={client}
            onOpenSettings={onOpenSettings}
            itemId={rowId}
          />
        </EntryBoundary>
      </div>
    );
  };
  // All in one list and in the order of the page (`tailGap` counts from one to the next): what moves in it stays the same
  // element.
  const rows: ReactNode[] = [];
  if (view.loaded) {
    rows.push(...(renderLiveRow && drawnLive ? historyRows.with(liveRowAt, renderLiveRow(drawnLive, madeWay)) : historyRows));
    if (isLiveAlone && drawnLive?.id !== undefined) rows.push(newTurn(rowKeys.of(turnRowId(drawnLive.id)), drawnLive, { madeWay }));
    if (!view.anchorHasNewer) {
      if (view.unsent.length > 0) {
        rows.push(
          <UnsentStatus
            key="unsent"
            messages={view.unsent}
            gap={tailGap("line")}
            onRestore={onRestoreUnsent}
            onDismiss={() =>
              client.dismissUnsent(
                id,
                view.unsent.map((message) => message.id),
              )
            }
          />,
        );
      }
      for (const item of sending ?? []) {
        if (absorbedSendingKeys.has(item.key)) continue;
        rows.push(
          item.trigger ? (
            <EntryBoundary key={`sending-${item.key}`} fallback={renderFailedFallback} gap={tailGap("line")}>
              <StandaloneTriggerLine trigger={item.trigger} details={item.details} client={client} itemId={`sending-${item.key}`} />
            </EntryBoundary>
          ) : (
            waitingMessage(`sending-${item.key}`, sendingEntry(item), { note: heldNote })
          ),
        );
      }
      if (pendingSteers) rows.push(...pendingSteerBubbles({ client, items: pendingSteers, waitingIds, heldNote, render: waitingMessage }));
      // The thought that gives way goes on below the message as the one about it.
      const goesOnBelow = madeWay && live?.now.is === "thinking" ? { ...TO_BEGIN, now: { is: "thinking", since: live.now.since } as const } : TO_BEGIN;
      if (isToBegin) rows.push(newTurn(rowKeys.next, live && !madeWay ? live : goesOnBelow, { isNext: madeWay }));
    }
  }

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
                  {!hasMessages && !sending?.length && !live && !isCompacting && view.unsent.length === 0 && empty && (
                    <div {...stylex.props(styles.chatEmptyState)}>
                      {typeof empty === "string" ? <EmptyState bare tall icon={IconBubble2} title={empty} /> : empty}
                    </div>
                  )}
                  {/* Before the rows: leaving, it reads them while they are still in the document. */}
                  <RememberScrollPosition conversationId={id} scrollEl={scrollEl} scroll={scroll} placed={placed} seen={seenSeq} />
                  {rows.length > 0 && <div {...stylex.props(styles.messageList)}>{rows}</div>}
                  {/* After the rows, so they have committed when it puts the reader's place back. */}
                  <AnchorKeeper
                    liveTurnId={live?.id === undefined ? undefined : (visibleItems[liveRowAt]?.id ?? turnRowId(live.id))}
                    firstSeq={shownFirstSeq}
                    firstRowId={visibleItems[0]?.id}
                    box={box}
                    scroll={scroll}
                  />
                  {showCompacting && (
                    <CompactionStatus gap={tailGap("line")} overflow={view.turn?.now.is === "organizing" && view.turn.now.reason === "overflow"} />
                  )}
                  {!view.anchorHasNewer && view.dock && view.dock.notes.length > 0 && (
                    <>
                      <Gap px={tailGap("line")} />
                      <PendingNotes client={client} conversationId={id} notes={view.dock.notes} onSelectConversation={onSelectConversation} />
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
        streaming={isAtWork(view)}
        lastSeq={lastSeq}
        onScrollToBottom={scrollToBottom}
      />
      <QuoteToolbar scrollEl={scrollEl} items={items} />
    </div>
  );
}
