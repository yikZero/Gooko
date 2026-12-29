// Streaming chat column: owns useConversationView(client, id), drag/drop, SetupProgressCard, Conversation,
// DecisionCard, and Composer — isolating 60fps streaming updates from ConversationHeader and SessionDetails.

import * as stylex from "@stylexjs/stylex";
import { type RefObject, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "@/components/ui/Toaster";
import { chatColors } from "@/theme/chatColors";
import { sharedStyles } from "@/theme/shared.styles";
import type { AnswerItem, AssistantTint } from "../../../../../src/protocol.ts";
import { isLongTermId } from "../../../../../src/shared/conversation-ids.ts";
import {
  type ConversationInfo,
  type FileObject,
  type GookoClient,
  type HandoffMessage,
  isStopping,
  type McpSignInNotice,
  type MessageQuote,
  type QueuedMessage,
  type SetupProgress,
  useClient,
  useConversationView,
} from "../../client.ts";
import { dockDecisionOf, dockMcpSignInsOf, dockRoutineSecretsOf, dockSecretOf, turnWaitsOn } from "../../clientLive.ts";
import { DecisionCard } from "../../components/DecisionCard.tsx";
import { ConnectToStart, NoModelNotice, noModelAvailable } from "../../components/NoModelNotice.tsx";
import { SetupProgressCard } from "../../components/SetupProgressCard.tsx";
import { draftStore } from "../../drafts.ts";
import type { UploadOptions } from "../../files/resolver.ts";
import { useT } from "../../i18n.ts";
import { useLocalPaused } from "../../localService.ts";
import type { ModelChoices } from "../../models.ts";
import { isRunConversation } from "../../navigation.ts";
import { errorText, type Failure, failureOf } from "../../requestError.ts";
import { stopConversation, takeBack } from "../../takeBack.ts";
import { useIsDark } from "../../theme.ts";
import { composerStyles } from "../Composer.styles.ts";
import { Composer, type ComposerHandle, type SendHow } from "../Composer.tsx";
import { Conversation, type ConversationHandle } from "../Conversation.tsx";
import { McpSignInDock } from "../mcp/McpSignInDock.tsx";
import { RoutineSecretWarning } from "../routines/RoutineSecretWarning.tsx";
import type { SettingsSection } from "../Sidebar.tsx";
import { conversationStyles } from "./conversation.styles.ts";
import { DockedCard } from "./DockedCard.tsx";
import { QueueDock } from "./QueueDock.tsx";
import { type QuoteActions, QuoteActionsContext } from "./quoting.ts";
import { ReplyAnnouncer } from "./ReplyAnnouncer.tsx";
import { SecretRequestCard } from "./SecretRequestCard.tsx";
import { canBeEdited, isOwnWords, notStored, outgoingMessages, queueingMessages, type SendingMessage } from "./sendingEcho.ts";
import type { QueuedActions } from "./UserItem.tsx";
import { useDecisionDock } from "./useDecisionDock.ts";
import { FileDropOverlay, useFileDrop } from "./useFileDrop.tsx";

const EMPTY_QUEUE: readonly QueuedMessage[] = [];
const EMPTY_HANDOFF: readonly HandoffMessage[] = [];
const NO_IDS: ReadonlySet<string> = new Set();
const NO_SIGN_INS: readonly McpSignInNotice[] = [];

/** Sends whose answer was lost, per conversation: resending the same text reuses the key, so it never runs twice. */
const lostSends = new Map<string, { text: string; key: string }>();
const sendsInFlight = new Map<string, { text: string; result: Promise<boolean> }>();

/** Clears retained retry keys (called on unpair). */
export function clearLostSends(): void {
  lostSends.clear();
}

/** What goes with a message besides its words and files: what it replies to, or the quick replies it answers (`Dock.next`). */
interface SendExtra {
  readonly quote?: MessageQuote;
  readonly next?: string;
}

export interface ChatColumnHandle {
  send(message: string, how: SendHow, files?: FileObject[], extra?: SendExtra): Promise<boolean>;
  focus(): void;
}

export interface ConversationChatColumnProps {
  chatHandleRef?: RefObject<ChatColumnHandle | null>;
  client: GookoClient;
  id: string;
  info?: ConversationInfo;
  assistantTint?: AssistantTint;
  /** What the conversation's assistant is called; none in a coding session. */
  assistantName?: string;
  readOnly: boolean;
  jumpSeq?: number;
  jumpNonce?: number;
  /** Goes to an entry of this conversation. */
  onJumpTo?: (seq: number) => void;
  models: ModelChoices;
  setupProgress?: SetupProgress;
  onRefreshSessionQuiet: () => void;
  onDone: () => void;
  onOpenSettings?: (section: SettingsSection) => void;
  onSelectConversation?: (id: string) => void;
}

export function ConversationChatColumn({
  chatHandleRef,
  client,
  id,
  info,
  assistantTint,
  assistantName,
  readOnly,
  jumpSeq,
  jumpNonce,
  onJumpTo,
  models,
  setupProgress,
  onRefreshSessionQuiet,
  onDone,
  onOpenSettings,
  onSelectConversation,
}: ConversationChatColumnProps) {
  const t = useT();
  const isDark = useIsDark();
  // Subscribing here isolates 60fps streaming token deltas from ConversationHeader, ResizablePanelGroup, and SessionDetails.
  const view = useConversationView(client, id);
  const connected = useClient(client, () => client.status === "connected");
  const midTurn = useClient(client, () => client.midTurn);
  /** Why the last message or answer was not sent. */
  const [notice, setNotice] = useState<Failure>();
  useEffect(() => {
    if (connected) setNotice((prev) => (prev?.unsent ? undefined : prev));
  }, [connected]);
  const [setupBusy, setSetupBusy] = useState<"retry" | "skip" | "cancel" | null>(null);
  const [editingQueueItem, setEditingQueueItem] = useState<QueuedMessage | null>(null);
  const [busyQueueId, setBusyQueueId] = useState<string | null>(null);
  // Optimistic queue state: ids steered locally before the server confirms, and a local order while a reorder is in flight.
  const [steeringIds, setSteeringIds] = useState<readonly string[]>([]);
  const [localOrder, setLocalOrder] = useState<readonly string[] | null>(null);
  const [sendingAll, setSendingAll] = useState<readonly SendingMessage[]>([]);
  const composerRef = useRef<ComposerHandle>(null);
  const conversationRef = useRef<ConversationHandle>(null);
  const activeIdRef = useRef(id);
  useLayoutEffect(() => {
    activeIdRef.current = id;
  }, [id]);

  const uploadFile = useCallback((file: File, options: UploadOptions) => client.uploadFile(id, file, options), [client, id]);
  const canAttach = !readOnly && info?.setup !== "preparing" && info?.setup !== "failed";
  const running = !readOnly && view.state.turnStartedAt !== undefined;
  const dock = view.draft.dock;
  const queuedItems = useMemo(() => notStored(dock?.queue ?? EMPTY_QUEUE, view.entries), [dock?.queue, view.entries]);
  // Taken by the host, not by the agent yet (`HandoffMessage`): each shows where it will be, waiting.
  const handoff = dock?.handoff ?? EMPTY_HANDOFF;
  const pendingDecision = useMemo(() => dockDecisionOf(dock), [dock]);
  const pendingSecretRequest = useMemo(() => dockSecretOf(dock), [dock]);
  const routineSecretNotices = useMemo(() => dockRoutineSecretsOf(dock), [dock]);
  const mcpSignIns = useMemo(() => dockMcpSignInsOf(dock), [dock]);
  // Stop also ends a compaction and drops what waits on the way. A long-term conversation's compaction (after its run)
  // shows only while something waits on it, and so does Stop.
  const longTerm = info?.kind ? info.kind === "main" || info.kind === "assistant" : isLongTermId(id);
  const stoppable = !readOnly && (handoff.length > 0 || (Boolean(view.state.compacting) && !longTerm));
  // Sent from here or held by the host, and not in the agent's queue yet: each shows where it will be, as on its way.
  const queueing = useMemo(() => queueingMessages(sendingAll, handoff, id, view.entries, queuedItems), [sendingAll, handoff, id, view.entries, queuedItems]);
  const queueingFollowUps = useMemo(() => queueing.filter((item) => item.mode === "follow_up"), [queueing]);
  // On their way to the agent rather than in its queue: those, and follow-ups being sent now.
  const waitingIds = useMemo(
    () => (queueing.length + steeringIds.length === 0 ? NO_IDS : new Set([...queueing.map((item) => item.id), ...steeringIds])),
    [queueing, steeringIds],
  );

  useEffect(() => {
    // While its edit is being stored, the host's answer says what became of it.
    if (!editingQueueItem || busyQueueId === editingQueueItem.id) return;
    if (!canBeEdited(editingQueueItem.id, queuedItems)) {
      // What was changed in it stays, and the composer says that instead.
      if (!composerRef.current?.hasQueueEdits()) toast.info(t("queue.alreadySent"));
      setEditingQueueItem(null);
    }
  }, [busyQueueId, editingQueueItem, queuedItems, t]);

  const pendingSteers = useMemo(
    () =>
      readOnly
        ? []
        : [...queuedItems.filter((item) => item.mode === "steer" || steeringIds.includes(item.id)), ...queueing.filter((item) => item.mode === "steer")],
    [readOnly, queuedItems, steeringIds, queueing],
  );
  const followUps = useMemo(() => {
    const rest = queuedItems.filter((item) => item.mode === "follow_up" && !steeringIds.includes(item.id));
    if (!localOrder) return rest;
    // Pin non-person rows in place while optimistically reordering only the person's own slots (mirrors server personOnly reorder).
    const own = rest.filter((item) => !item.sender);
    const rank = (item: QueuedMessage) => {
      const idx = localOrder.indexOf(item.id);
      return idx === -1 ? localOrder.length : idx;
    };
    const orderedOwn = [...own].sort((x, y) => rank(x) - rank(y));
    let cursor = 0;
    return rest.map((item) => (item.sender ? item : orderedOwn[cursor++]!));
  }, [localOrder, queuedItems, steeringIds]);

  const handleQueueSteerNow = useCallback(
    (item: QueuedMessage) => {
      setSteeringIds((prev) => (prev.includes(item.id) ? prev : [...prev, item.id]));
      if (editingQueueItem?.id === item.id) setEditingQueueItem(null);
      conversationRef.current?.scrollToBottom();
      void client
        .request("conversations.queue.sendNow", { id, itemId: item.id })
        .then((res) => {
          if (res.alreadySent) toast.info(t("queue.alreadySent"));
        })
        .catch((err) => {
          toast.error(err instanceof Error ? err.message : String(err));
        })
        .finally(() => {
          // The server's queue now carries the item as a steer (or it failed and returns to the queue).
          if (activeIdRef.current === id) setSteeringIds((prev) => prev.filter((other) => other !== item.id));
        });
    },
    [client, editingQueueItem?.id, id, t],
  );

  const reorderSeq = useRef(0);
  const handleQueueReorder = useCallback(
    (itemIds: string[]) => {
      const seq = ++reorderSeq.current;
      setLocalOrder(itemIds);
      void client
        .request("conversations.queue.reorder", { id, itemIds })
        .catch((err) => {
          toast.error(err instanceof Error ? err.message : String(err));
        })
        .finally(() => {
          if (reorderSeq.current === seq) setLocalOrder(null);
        });
    },
    [client, id],
  );

  /** Takes a message out of the queue; the message, unless it is not: it was read by then, or the server did not hear. */
  const withdraw = useCallback(
    async (item: QueuedMessage, giveBack = false) => {
      if (busyQueueId) return undefined;
      setBusyQueueId(item.id);
      if (editingQueueItem?.id === item.id) setEditingQueueItem(null);
      try {
        const res = await client.request("conversations.queue.delete", { id, itemId: item.id, giveBack });
        if (!res.alreadySent) return res.removed?.[0] ?? item;
        toast.info(t("queue.alreadySent"));
      } catch (err) {
        toast.error(errorText(err));
      } finally {
        setBusyQueueId(null);
      }
      return undefined;
    },
    [busyQueueId, client, editingQueueItem?.id, id, t],
  );
  const handleQueueDelete = useCallback((item: QueuedMessage) => void withdraw(item), [withdraw]);

  const handleQueueClearAll = useCallback(() => {
    if (busyQueueId) return;
    setBusyQueueId("__all__");
    setEditingQueueItem(null);
    void client
      // Steers already show in the conversation as sending; clearing the shelf must not drop them.
      .request("conversations.queue.clear", { id, keepSteer: true })
      .then((res) => {
        // What the server took out (not what this window showed): an item Pi took meanwhile is not sent twice.
        // Only the person's own messages (no sender tag) may be restored as user follow-ups.
        const cleared = (res.removed ?? []).filter((item) => item.mode === "follow_up" && !item.sender);
        if (cleared.length === 0) return;
        // No confirmation before clearing: the toast puts the messages back in their old order instead.
        const restore = async () => {
          const liveView = client.view(id);
          const stillRunning = liveView.state.turnStartedAt !== undefined;
          // If the turn already settled (or stands still on a decision card), restore to composer draft instead of starting an unintended turn.
          const decision = dockDecisionOf(liveView.draft.dock);
          if (!stillRunning || turnWaitsOn(decision)) {
            draftStore.putBack(id, cleared);
            return;
          }
          for (const item of cleared) {
            const fileIds = item.files?.map((f) => ({ id: f.id, name: f.name }));
            const result = await client.command(id, {
              type: "follow_up",
              message: item.text,
              ...(fileIds?.length ? { fileIds } : {}),
              ...(item.quote ? { quote: item.quote } : {}),
            });
            if (result.status !== "accepted" && result.status !== "duplicate") {
              toast.error(result.error ? t("composer.notSentWhy", { error: result.error }) : t("composer.notSent"));
              return;
            }
          }
        };
        toast(t("queue.cleared", { count: cleared.length }), {
          action: { label: t("queue.undo"), onClick: () => void restore() },
        });
      })
      .catch((err) => {
        toast.error(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        setBusyQueueId(null);
      });
  }, [busyQueueId, client, id, t]);

  // Taken out before it is changed: the model could read it in the middle of that.
  const takeBackQueued = useCallback(
    async (item: QueuedMessage) => {
      const taken = await withdraw(item, true);
      if (!taken) return;
      takeBack(client, id, [taken]);
      if (activeIdRef.current === id) composerRef.current?.focus();
    },
    [client, id, withdraw],
  );
  const steerActions = useMemo<QueuedActions>(
    () => ({ edit: (item) => void takeBackQueued(item), withdraw: handleQueueDelete }),
    [takeBackQueued, handleQueueDelete],
  );

  /** The one of theirs sent last that the model has not read. */
  const lastQueued = useMemo(
    () =>
      queuedItems.reduce<QueuedMessage | undefined>((last, item) => (!isOwnWords(item) || item.createdAt < (last?.createdAt ?? 0) ? last : item), undefined),
    [queuedItems],
  );
  const handleEditLastQueued = useCallback(() => {
    if (!lastQueued || busyQueueId) return;
    if (lastQueued.mode === "steer") void takeBackQueued(lastQueued);
    else setEditingQueueItem(lastQueued);
  }, [busyQueueId, lastQueued, takeBackQueued]);

  const handleCancelQueueEdit = useCallback(() => setEditingQueueItem(null), []);
  const handleOpenModels = useMemo(() => (onOpenSettings ? () => onOpenSettings("models") : undefined), [onOpenSettings]);
  const hasModels = !noModelAvailable(models);
  const serverOff = useLocalPaused(client);
  // An account came: why the last message was not sent is over.
  const hadModels = useRef(hasModels);
  useEffect(() => {
    if (hasModels && !hadModels.current) setNotice(undefined);
    hadModels.current = hasModels;
  }, [hasModels]);

  const queueShelf = useMemo(
    () =>
      followUps.length + queueingFollowUps.length > 0 ? (
        <QueueDock
          queue={followUps}
          waiting={queueingFollowUps}
          waitingLabel={view.state.compacting ? t("queue.afterCompaction") : t("queue.sending")}
          editingId={editingQueueItem?.id}
          busyItemId={busyQueueId}
          onSteerNow={handleQueueSteerNow}
          onEdit={setEditingQueueItem}
          onDelete={handleQueueDelete}
          onReorder={handleQueueReorder}
          onClearAll={handleQueueClearAll}
        />
      ) : null,
    [
      followUps,
      queueingFollowUps,
      view.state.compacting,
      t,
      editingQueueItem?.id,
      busyQueueId,
      handleQueueSteerNow,
      handleQueueDelete,
      handleQueueReorder,
      handleQueueClearAll,
    ],
  );

  const hasUnsent = Boolean(info?.unsentMessage || info?.unsentFiles?.length);
  const composerNote = useMemo(
    () => (notice ? <span {...stylex.props(sharedStyles.noteError)}>{notice.error}</span> : hasUnsent ? t("composer.unsent") : undefined),
    [notice, hasUnsent, t],
  );

  const handleSaveQueueEdit = useCallback(
    async (itemId: string, nextText: string, nextFiles: FileObject[]): Promise<"saved" | "already_sent" | "failed"> => {
      setBusyQueueId(itemId);
      try {
        const fileIds = nextFiles.map((f) => ({ id: f.id, name: f.name }));
        const res = await client.request("conversations.queue.edit", { id, itemId, text: nextText, fileIds });
        setEditingQueueItem(null);
        return res.alreadySent ? "already_sent" : "saved";
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
        return "failed";
      } finally {
        setBusyQueueId(null);
      }
    },
    [client, id],
  );

  // At the tail: what was sent from here a moment ago, and what the host holds that starts a turn (from any device).
  const outgoing = useMemo(() => outgoingMessages(sendingAll, handoff, id, view.entries, queuedItems), [sendingAll, handoff, id, view.entries, queuedItems]);

  // An empty conversation says it in the middle of the page, with the button; once there is anything, above the composer.
  const blank = outgoing.length === 0 && view.unsent.length === 0 && !view.entries.some((e) => e.kind !== "hidden");
  const connectFirst = !hasModels && !readOnly && blank;

  /** A message sent now waits behind a turn or another message, rather than starting a turn. */
  const waitsBehind = running || outgoing.length > 0 || handoff.length > 0;
  const sendStateRef = useRef({ waitsBehind, midTurn, anchorHasNewer: view.anchorHasNewer });
  useLayoutEffect(() => {
    sendStateRef.current = { waitsBehind, midTurn, anchorHasNewer: view.anchorHasNewer };
  }, [waitsBehind, midTurn, view.anchorHasNewer]);

  const sayNotSent = useCallback(
    ({ error, unsent }: Partial<Failure>) => setNotice({ error: error ? t("composer.notSentWhy", { error }) : t("composer.notSent"), unsent }),
    [t],
  );
  const sendOnce = useCallback(
    async (message: string, sig: string, how: SendHow, files?: FileObject[], { quote, next }: SendExtra = {}) => {
      const targetId = id;
      const pending = lostSends.get(targetId);
      const retry = pending?.text === sig ? pending.key : undefined;
      const snap = sendStateRef.current;
      // Drawn at once, where the host will list it: at the tail when it starts a turn here, else with what waits behind
      // the turn or the message that is there. Not a "/" command (it may never become a message), not a retry (the
      // first attempt may already be there). While the conversation compacts it waits, drawn as waiting.
      const echo: SendingMessage | undefined =
        !retry && !message.startsWith("/") && (snap.waitsBehind || !snap.anchorHasNewer)
          ? {
              key: crypto.randomUUID(),
              conversation: targetId,
              mode: !snap.waitsBehind ? "prompt" : how === "prompt" ? snap.midTurn : how,
              text: message,
              files,
              quote,
            }
          : undefined;
      if (echo) setSendingAll((prev) => [...prev, echo]);
      const dropEcho = () => echo && setSendingAll((prev) => prev.filter((item) => item.key !== echo.key));
      // Head down at once, not after the round trip: the glide meets the message as it lands.
      conversationRef.current?.scrollToBottom();
      const fileIds = files?.map((f) => ({ id: f.id, name: f.name }));
      // The echo's key is the command's: the host lists it under that key, and this window draws it once.
      const command = {
        type: how,
        message,
        ...(fileIds?.length ? { fileIds } : {}),
        ...(quote ? { quote } : {}),
        ...(next && how === "prompt" ? { next } : {}),
      };
      const result = await client.command(targetId, command, retry ?? echo?.key);
      // Answered: from here on it is the host's, in what it holds, its queue or the conversation, or it was not taken.
      dropEcho();
      if (result.status === "accepted" || result.status === "duplicate") {
        lostSends.delete(targetId);
        if (activeIdRef.current === targetId) {
          setNotice(undefined);
        }
        return true;
      }
      if (result.status === "unknown" || (retry && result.status === "failed" && result.unsent)) {
        lostSends.set(targetId, { text: sig, key: retry ?? result.key });
        if (activeIdRef.current === targetId) setNotice({ error: t("composer.unknown") });
      } else {
        lostSends.delete(targetId);
        if (activeIdRef.current === targetId) sayNotSent(result);
      }
      return false;
    },
    [client, id, sayNotSent, t],
  );
  const send = useCallback(
    (message: string, how: SendHow, files?: FileObject[], extra?: SendExtra) => {
      const sig = [message, ...(files ?? []).map((a) => `${a.id}:${a.name}`), ...(extra?.quote ? [extra.quote.text] : [])].join("\0");
      // A send can wait out a restart; the same text sent again meanwhile (its draft is back after leaving) is that send.
      const waiting = sendsInFlight.get(id);
      if (waiting?.text === sig) return waiting.result;
      const result = sendOnce(message, sig, how, files, extra).finally(() => sendsInFlight.get(id)?.result === result && sendsInFlight.delete(id));
      sendsInFlight.set(id, { text: sig, result });
      return result;
    },
    [id, sendOnce],
  );
  const onQuickReply = useCallback((label: string, callId: string) => send(label, "prompt", undefined, { next: callId }), [send]);
  const onRetry = useCallback(() => send(t("chat.retry"), "prompt"), [send, t]);
  useImperativeHandle(
    chatHandleRef,
    () => ({
      send,
      focus: () => composerRef.current?.focus(),
    }),
    [send],
  );

  const onModel = useCallback(
    (model: string, thinking?: string) => {
      void client.request("conversations.setModel", { id: id, model, thinking }).catch((reason) => client.showError(failureOf(reason)));
    },
    [client, id],
  );

  const onStop = useCallback(() => {
    // A queued message being edited goes with the run, and comes back below as it was queued.
    if (editingQueueItem) composerRef.current?.cancelQueueEdit();
    void stopConversation(client, id).then((back) => {
      if (back.length === 0) return;
      if (activeIdRef.current === id) composerRef.current?.focus();
    });
  }, [client, editingQueueItem, id]);

  const handleSetupAction = async (action: "retry" | "skip" | "cancel") => {
    if (setupBusy) return;
    setSetupBusy(action);
    try {
      await client.request(`sessions.setup.${action}`, { id });
      if (activeIdRef.current === id) onRefreshSessionQuiet();
    } catch (reason) {
      if (activeIdRef.current === id) toast.error(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSetupBusy(null);
    }
  };

  const sendAnswer = useCallback(
    async (request: string, answers: readonly AnswerItem[]): Promise<boolean> => {
      const targetId = id;
      const snap = sendStateRef.current;
      const echo: SendingMessage | undefined =
        !snap.waitsBehind && !snap.anchorHasNewer
          ? {
              key: crypto.randomUUID(),
              conversation: targetId,
              text: "",
              answers,
            }
          : undefined;
      if (echo) setSendingAll((prev) => [...prev, echo]);
      const dropEcho = () => echo && setSendingAll((prev) => prev.filter((item) => item.key !== echo.key));
      conversationRef.current?.scrollToBottom();
      const result = await client.command(targetId, { type: "answer", request, answers }, echo?.key);
      dropEcho();
      if (result.status === "accepted" || result.status === "duplicate") {
        if (activeIdRef.current === targetId) setNotice(undefined);
        return true;
      }
      if (activeIdRef.current === targetId) sayNotSent(result);
      return false;
    },
    [client, id, sayNotSent],
  );

  const { pendingBatch, dockedDecisions, activeBatchAnswers, revealTick, decisionResetTick, onRevealDecision, onDecide } = useDecisionDock({
    id,
    pendingDecision,
    running,
    canAttach,
    sendAnswer,
    confirmUpdate: async (request) => {
      try {
        await client.request("server.update.start", { requestId: request });
      } catch (error) {
        toast.error(t("serverUpdate.notStarted", { error: error instanceof Error ? error.message : String(error) }));
        throw error;
      }
    },
  });

  const cardShown = dockedDecisions.length > 0;
  const focusComposer = useCallback(() => composerRef.current?.focus(), []);

  // Not while a queued message is edited: what it replies to stays as it was sent.
  const canQuote = !readOnly && !connectFirst && !editingQueueItem && info?.setup !== "preparing" && info?.setup !== "failed";
  const quoteActions = useMemo<QuoteActions>(
    () => ({ ...(canQuote ? { quote: (quote) => composerRef.current?.quote(quote) } : {}), ...(onJumpTo ? { jumpTo: onJumpTo } : {}) }),
    [canQuote, onJumpTo],
  );

  const drop = useFileDrop(canAttach, (files) => composerRef.current?.addFiles(files));

  // Memoized as a whole: the composer is memo'd and this column renders on every streamed token.
  const composerAbove = useMemo(
    () =>
      // Nothing at all: no shelf behind the composer.
      // Not known to be empty before it is loaded.
      hasModels || connectFirst || !view.loaded ? (
        queueShelf
      ) : (
        <>
          <NoModelNotice client={client} onOpenModels={handleOpenModels} resumeSetup xstyle={composerStyles.shelfRow} />
          {queueShelf}
        </>
      ),
    [hasModels, connectFirst, view.loaded, client, handleOpenModels, queueShelf],
  );

  const isSetupStage = (info?.setup === "preparing" || info?.setup === "failed") && view.entries.length === 0;

  return (
    // A file drop target wrapping the chat column (useFileDrop).
    <div {...stylex.props(conversationStyles.pageCol, chatColors(id, assistantTint, isDark))} data-chat-column="" {...drop.handlers}>
      {isSetupStage ? (
        <div {...stylex.props(conversationStyles.setupStage)}>
          <SetupProgressCard
            key={id}
            setup={info.setup === "failed" ? "failed" : "preparing"}
            error={info.error}
            unsentMessage={info.unsentMessage}
            progress={setupProgress}
            busyAction={setupBusy}
            onAction={(action) => void handleSetupAction(action)}
            onDone={info.setup === "failed" ? onDone : undefined}
          />
        </div>
      ) : (
        <>
          <QuoteActionsContext value={quoteActions}>
            <Conversation
              conversationRef={conversationRef}
              id={id}
              kind={info?.kind}
              view={view}
              client={client}
              assistantName={assistantName}
              empty={
                connectFirst ? (
                  <ConnectToStart client={client} onOpenModels={handleOpenModels} />
                ) : models.fallback === undefined || info?.kind === "main" ? undefined : ( // Gooko speaks first there, any moment now.
                  t("chat.empty")
                )
              }
              serverOff={serverOff}
              pendingAskCallId={cardShown ? pendingBatch?.callId : undefined}
              pendingSteers={pendingSteers}
              waitingIds={waitingIds}
              queuedActions={readOnly ? undefined : steerActions}
              sending={outgoing}
              jumpSeq={jumpSeq}
              jumpNonce={jumpNonce}
              onQuickReply={onQuickReply}
              onRetry={readOnly ? undefined : onRetry}
              onRevealDecision={onRevealDecision}
              onOpenSettings={onOpenSettings}
              onSelectConversation={onSelectConversation}
              onRestoreUnsent={
                !readOnly
                  ? () => {
                      takeBack(client, id, view.unsent);
                      composerRef.current?.focus();
                    }
                  : undefined
              }
            />
          </QuoteActionsContext>
          {/* A key of its own: the composer beside it has the id, and React loses one of two siblings with the same key. */}
          <ReplyAnnouncer
            key={`announcer:${id}`}
            name={assistantName ?? t("search.roleAssistant")}
            known={view.loaded && !view.fromCache}
            streaming={Boolean(view.state.streaming)}
            asking={cardShown}
          />
          {drop.dragging && <FileDropOverlay maxFileBytes={client.uploadLimits.maxFileBytes} />}
          {!readOnly &&
            routineSecretNotices.map((notice) => (
              <div key={notice.routine} {...stylex.props(conversationStyles.decisionDock)}>
                <RoutineSecretWarning client={client} routine={notice.routine} name={notice.name} secrets={notice.secrets} />
              </div>
            ))}
          {!readOnly && (
            <McpSignInDock client={client} conversationId={id} notices={mcpSignIns.length ? mcpSignIns : NO_SIGN_INS} onFocusLeft={focusComposer} />
          )}
          {!readOnly && pendingSecretRequest && (
            <DockedCard key={pendingSecretRequest.id} onFocusLeft={focusComposer}>
              <SecretRequestCard client={client} conversationId={id} request={pendingSecretRequest} />
            </DockedCard>
          )}
          {pendingBatch && cardShown && (
            <DockedCard onFocusLeft={focusComposer}>
              <DecisionCard
                key={`${pendingBatch.callId}:${decisionResetTick}`}
                questions={dockedDecisions}
                answers={activeBatchAnswers}
                reveal={revealTick}
                onDecide={(qId, answer) => void onDecide(qId, answer)}
              />
            </DockedCard>
          )}
          {readOnly ? (
            <div {...stylex.props(conversationStyles.readOnlyBar)} role="status">
              <span>{isRunConversation(id) ? t("routines.runReadOnly") : t("chat.removedAssistant")}</span>
            </div>
          ) : info?.setup === "preparing" || info?.setup === "failed" ? (
            <SetupProgressCard
              key={id}
              setup={info.setup}
              error={info.error}
              unsentMessage={info.unsentMessage}
              progress={setupProgress}
              busyAction={setupBusy}
              onAction={(action) => void handleSetupAction(action)}
              onDone={info.setup === "failed" ? onDone : undefined}
            />
          ) : (
            <Composer
              key={id}
              client={client}
              draftKey={id}
              autoFocus={!jumpSeq}
              focusIfDraft={!jumpSeq}
              composerRef={composerRef}
              running={running}
              midTurn={midTurn}
              questionWaits={cardShown && turnWaitsOn(pendingDecision)}
              stoppable={stoppable}
              stopping={isStopping(view)}
              models={models}
              model={view.state.model ?? info?.model}
              thinking={view.state.thinkingLevel ?? models.thinking}
              initialText={info?.unsentMessage}
              initialFiles={info?.unsentFiles}
              above={composerAbove}
              editingQueueItem={editingQueueItem}
              onSaveQueueEdit={handleSaveQueueEdit}
              onCancelQueueEdit={handleCancelQueueEdit}
              onEditLastQueued={lastQueued ? handleEditLastQueued : undefined}
              followsDefault={longTerm && info ? !info.ownModel : undefined}
              onModel={onModel}
              onUploadFile={uploadFile}
              onSend={send}
              onStop={onStop}
              note={composerNote}
            />
          )}
        </>
      )}
    </div>
  );
}
