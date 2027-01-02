// One conversation as a page: header, streaming chat column, the panel beside it (its history, or a session's details),
// and Merge PR dialog.

import * as stylex from "@stylexjs/stylex";
import {
  Activity,
  addTransitionType,
  type ReactNode,
  startTransition,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/Resizable";
import { toast } from "@/components/ui/Toaster";
import { isLongTermId, isMainId } from "../../../../src/shared/conversation-ids.ts";
import { type AssistantInfo, type ConnectionStatus, type ConversationInfo, type GookoClient, isAtWork, type PrInfo, useClient } from "../client.ts";
import { modalIsOpen } from "../components/focusTrap.ts";
import { useGookoIdentity } from "../components/GookoIdentity.tsx";
import { StepNamesContext } from "../components/StepLine.tsx";
import { stepNamesOf } from "../components/stepWords.ts";
import { useT } from "../i18n.ts";
import { isPrimaryModifier } from "../keys.ts";
import { lazyView } from "../lazyView.ts";
import type { ModelChoices } from "../models.ts";
import { useSame } from "../sameRows.ts";
import { type ChatColumnHandle, ConversationChatColumn } from "./conversation/ConversationChatColumn.tsx";
import { ConversationHeader } from "./conversation/ConversationHeader.tsx";
import { conversationStyles } from "./conversation/conversation.styles.ts";
import { ASSISTANT_DETAILS_KEY, detailsOpen, sessionHasWorktree } from "./conversation/detailsPanel.ts";
import { isReadOnly } from "./conversation/readOnly.ts";
import { SideDrawer } from "./conversation/SideDrawer.tsx";
import { usePanelGlide } from "./conversation/usePanelGlide.ts";
import { useSessionInfo } from "./conversation/useSessionInfo.ts";
import { useSidePanel } from "./conversation/useSidePanel.ts";
import { EMPTY_SEARCH } from "./history/historySearch.ts";
import type { SettingsSection } from "./Sidebar.tsx";
import type { SessionDetailsTab } from "./session/sessionInfo.ts";
import { prsOf } from "./session/shownPrs.ts";
import { useTaskActions } from "./tasks/taskText.ts";

const SessionDetails = lazyView(() => import("./SessionDetails.tsx").then((m) => m.SessionDetails));
const AssistantPanel = lazyView(() => import("./assistant/AssistantPanel.tsx").then((m) => m.AssistantPanel));
const ConversationHistory = lazyView(() => import("./history/ConversationHistory.tsx").then((m) => m.ConversationHistory));
const MergePrDialog = lazyView(() => import("./conversation/MergePrDialog.tsx").then((m) => m.MergePrDialog));

export { clearLostSends } from "./conversation/ConversationChatColumn.tsx";

const DETAILS_KEY = "gooko.details";
const DETAILS_SIZE_KEY = "gooko.detailsSize";
const detailsTabMemory = new Map<string, SessionDetailsTab>();

function readDetailsSize(): number {
  const n = Number(localStorage.getItem(DETAILS_SIZE_KEY));
  return Number.isFinite(n) && n >= 24 && n <= 65 ? n : 35;
}

const noop = () => undefined;

export interface ConversationPageProps {
  client: GookoClient;
  status: ConnectionStatus;
  errorBanner?: ReactNode;
  info?: ConversationInfo;
  id: string;
  /** What to call it until the server said what it is. */
  title?: string;
  jumpSeq?: number;
  jumpNonce?: number;
  models: ModelChoices;
  collapsed: boolean;
  onRename: (id: string, title: string) => void;
  onOpenSettings?: (section: SettingsSection) => void;
  onSelectConversation?: (id: string) => void;
  /** Goes up when the panel is asked for from outside this page ("Edit" in the sidebar and in Settings). */
  detailsAsked?: number;
  onAssistantDeleted?: (id: string) => void;
}

export function ConversationPage({
  client,
  status,
  errorBanner,
  info,
  id,
  title,
  jumpSeq,
  jumpNonce,
  models,
  collapsed,
  onRename,
  onOpenSettings,
  onSelectConversation,
  detailsAsked = 0,
  onAssistantDeleted = noop,
}: ConversationPageProps) {
  const t = useT();
  const own = useGookoIdentity();
  const assistants = useClient(client, () => client.assistants);
  const projects = useClient(client, () => client.projects);
  const conversations = useClient(client, () => client.conversations);
  // The names tool rows say for the ids they were given (sessions, assistants, projects). Every turn on the page reads
  // them, and the lists change with each thing a task does: another object is for other names only.
  const stepNames = useSame(useMemo(() => stepNamesOf(conversations, assistants, projects), [conversations, assistants, projects]));
  // Subscribe only to coarse view fields so 60fps token deltas never re-render header, split layout, or SessionDetails.
  const subscribeView = useCallback((listener: () => void) => client.onViewChange(id, listener), [client, id]);
  const turnGoing = useSyncExternalStore(subscribeView, () => isAtWork(client.view(id)));
  const unlistedInfo = useSyncExternalStore(subscribeView, () => client.view(id).info);

  const effectiveInfo = info ?? unlistedInfo;
  const readOnly = isReadOnly(id, effectiveInfo);
  // A task's conversation, with its folder in place (a finished one's is put away, and made again when it goes on).
  const session = effectiveInfo?.kind === "session" && effectiveInfo.setup !== "archived";
  const specialist: AssistantInfo | undefined = effectiveInfo?.kind === "assistant" ? assistants.find((a) => a.conversationId === effectiveInfo.id) : undefined;
  const longTerm = isLongTermId(id) && !readOnly;
  const [activeJump, setActiveJump] = useState<{ seq: number; nonce: number } | null>(() => (jumpSeq && jumpSeq > 0 ? { seq: jumpSeq, nonce: 1 } : null));
  const externalJumpKey = `${jumpSeq ?? 0}:${jumpNonce ?? 0}`;
  const [syncedJumpKey, setSyncedJumpKey] = useState(externalJumpKey);
  if (syncedJumpKey !== externalJumpKey) {
    setSyncedJumpKey(externalJumpKey);
    if (jumpSeq && jumpSeq > 0) {
      setActiveJump((prev) => ({ seq: jumpSeq, nonce: (prev?.nonce ?? 0) + 1 }));
    }
  }
  // Open by itself only for a session with a worktree (detailsPanel.ts); a toggle on this page wins.
  const detailsKey = longTerm ? ASSISTANT_DETAILS_KEY : DETAILS_KEY;
  const [storedDetails] = useState(() => localStorage.getItem(detailsKey));
  const side = useSidePanel(session || longTerm, (choice) =>
    detailsOpen(storedDetails, longTerm ? storedDetails === "1" : sessionHasWorktree(effectiveInfo), choice),
  );
  const { panel, details, historyOpen, search: historySearch, detailsShown } = side;
  // Refreshed only when toggling details ON (never during drag) so dragging doesn't re-render or break double-click reset.
  const [detailsDefaultSize, setDetailsDefaultSize] = useState(readDetailsSize);
  const pageBodyRef = useRef<HTMLElement>(null);
  const paneRef = useRef<HTMLDivElement>(null);
  const { drawn, byHand } = usePanelGlide(panel, pageBodyRef, paneRef, detailsDefaultSize);
  const [narrow, setNarrow] = useState(false);
  const floating = narrow ? panel : undefined;
  const detailsToggleRef = useRef<HTMLButtonElement>(null);
  const [detailsTab, setDetailsTabState] = useState<SessionDetailsTab>(() => detailsTabMemory.get(id) ?? "changes");
  const setDetailsTab = useCallback(
    (next: SessionDetailsTab) => {
      detailsTabMemory.set(id, next);
      if (detailsTabMemory.size > 40) {
        const first = detailsTabMemory.keys().next().value;
        if (first) detailsTabMemory.delete(first);
      }
      startTransition(() => {
        addTransitionType("tab-switch");
        setDetailsTabState(next);
      });
    },
    [id],
  );
  const [selectedWorkspace, setSelectedWorkspace] = useState<string | undefined>(undefined);
  const [actionBusy, setActionBusy] = useState(false);
  const actionBusyRef = useRef(false);
  /** The pull request being merged. */
  const [toMerge, setToMerge] = useState<PrInfo>();
  const [merging, setMerging] = useState(false);
  const chatHandleRef = useRef<ChatColumnHandle>(null);
  const focusComposer = useRef(false);

  const showDetails = useCallback(
    (next: boolean) => {
      localStorage.setItem(detailsKey, next ? "1" : "0");
      byHand();
      if (next) startTransition(() => setDetailsDefaultSize(readDetailsSize()));
      side.showDetails(next);
    },
    [byHand, detailsKey, side.showDetails],
  );
  const toggleDetails = useCallback(() => showDetails(!detailsShown()), [showDetails, detailsShown]);

  // A page opened by asking for it starts with it open (`storedDetails`).
  const askedBefore = useRef(detailsAsked);
  useEffect(() => {
    if (askedBefore.current === detailsAsked) return;
    askedBefore.current = detailsAsked;
    showDetails(true);
  }, [detailsAsked, showDetails]);

  const openHistory = useCallback(() => {
    byHand();
    startTransition(() => setDetailsDefaultSize(readDetailsSize()));
    side.openHistory();
  }, [byHand, side.openHistory]);

  const closeHistory = useCallback(() => {
    focusComposer.current = true;
    byHand();
    side.closeHistory();
  }, [byHand, side.closeHistory]);
  // Once it is closed, not before: under the drawer the chat is inert and takes no focus.
  useEffect(() => {
    if (historyOpen || !focusComposer.current) return;
    focusComposer.current = false;
    chatHandleRef.current?.focus();
  }, [historyOpen]);

  const closeDetails = useCallback(() => showDetails(false), [showDetails]);
  const closeFloating = floating === "history" ? closeHistory : closeDetails;

  const onPageKey = useEffectEvent((e: KeyboardEvent) => {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
    // The narrow page's drawer is not one: ⌘\ closes it.
    if (modalIsOpen()) return;
    if (!isPrimaryModifier(e) || e.altKey || e.shiftKey) return;
    const key = e.key.toLowerCase();
    if (key === "f") {
      e.preventDefault();
      openHistory();
    } else if (e.key === "\\" && (session || longTerm)) {
      e.preventDefault();
      toggleDetails();
    }
  });

  // ⌘F / Ctrl+F opens the history; ⌘\ toggles the details.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => onPageKey(e);
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const handleLocalJump = useCallback((seq: number) => {
    setActiveJump((prev) => ({ seq, nonce: (prev?.nonce ?? 0) + 1 }));
  }, []);

  /** A message picked in the panel, in the history or as where a memory came from: a drawer makes room for it. */
  const goToMessage = useCallback(
    (seq: number) => {
      if (narrowRef.current) side.makeRoom();
      handleLocalJump(seq);
    },
    [handleLocalJump, side.makeRoom],
  );

  const openAssistants = useCallback(() => onOpenSettings?.("assistants"), [onOpenSettings]);

  const goToDay = useCallback(
    (day: string) => {
      historySearch.current = { ...EMPTY_SEARCH, day };
      openHistory();
    },
    [openHistory, historySearch],
  );

  const infoPr = effectiveInfo?.pr;
  // What `sessions.get` words its next step by, beside the folder: its pull request, and whether its task is finished or
  // proposed as finished.
  const finishKey = useClient(client, () => {
    const task = client.tasks.find((item) => item.id === id);
    return task?.reason === "ready" ? `ready:${task.line ?? ""}` : task?.reason === "done" ? "done" : "";
  });
  const prKey = infoPr ? `${infoPr.number}:${infoPr.tone}:${infoPr.draft ? "draft" : ""}:${infoPr.open?.count ?? 0}:${infoPr.open?.tone ?? ""}` : "";
  const { sessionInfo, sessionRefreshTick, sessionLoading, sessionAsking, sessionFailed, loadSessionInfo, refreshSession } = useSessionInfo(
    client,
    id,
    session,
    effectiveInfo?.setup,
    effectiveInfo?.running,
    selectedWorkspace,
    prKey,
    finishKey,
  );

  // Switch the panel to a floating drawer when page-body is too narrow for a comfortable side-by-side split.
  const narrowRef = useRef(false);
  useEffect(() => {
    const el = pageBodyRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = () => {
      const next = el.clientWidth > 0 && el.clientWidth < 760;
      if (narrowRef.current && !next) setDetailsDefaultSize(readDetailsSize());
      narrowRef.current = next;
      setNarrow(next);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const openDetailsOn = useCallback(
    (tab: SessionDetailsTab) => {
      setDetailsTab(tab);
      showDetails(true);
    },
    [setDetailsTab, showDetails],
  );

  const refreshSessionQuiet = useCallback(() => {
    void loadSessionInfo(true);
  }, [loadSessionInfo]);

  const sendPromptText = useCallback(
    (text: string) => {
      if (actionBusyRef.current) return;
      actionBusyRef.current = true;
      setActionBusy(true);
      const run = chatHandleRef.current ? chatHandleRef.current.send(text, "prompt") : Promise.resolve(false);
      void run
        .then((ok) => {
          if (!ok) toast.error(t("composer.notSent"));
        })
        .finally(() => {
          actionBusyRef.current = false;
          setActionBusy(false);
        });
    },
    [t],
  );

  const taskActions = useTaskActions(client);
  const finishTask = useCallback(() => void taskActions.done({ id }), [id, taskActions]);
  const reopenTask = useCallback(() => void taskActions.reopen({ id }), [id, taskActions]);

  const closeMergeDialog = useCallback(() => setToMerge(undefined), []);

  const project = effectiveInfo?.project ? projects.find((p) => p.id === effectiveInfo.project) : undefined;
  const projectTitle = effectiveInfo?.kind === "run" ? t("routines.resultFrom") : (project?.title ?? effectiveInfo?.project ?? t("nav.noProject"));
  const running = !readOnly && turnGoing;
  // As last read: its checks may end while the dialog is open.
  const mergesLive = toMerge && prsOf(sessionInfo).find((one) => one.url === toMerge.url);
  const merges = mergesLive ?? toMerge;
  const assistantName = specialist?.name ?? (isMainId(id) ? own.name : undefined);
  const chatColumn = (
    <StepNamesContext value={stepNames}>
      <ConversationChatColumn
        chatHandleRef={chatHandleRef}
        client={client}
        id={id}
        info={effectiveInfo}
        assistantTint={specialist?.tint}
        assistantName={assistantName}
        readOnly={readOnly}
        jumpSeq={activeJump?.seq}
        jumpNonce={activeJump?.nonce}
        onJumpTo={handleLocalJump}
        models={models}
        setupProgress={sessionInfo?.setupProgress}
        onRefreshSessionQuiet={refreshSessionQuiet}
        onDone={finishTask}
        onOpenSettings={onOpenSettings}
        onSelectConversation={onSelectConversation}
      />
    </StepNamesContext>
  );

  const panelLabel = t(drawn === "history" ? "history.title" : "session.details");
  const sidePanel = (
    <>
      {drawn === "history" && (
        <ConversationHistory
          client={client}
          conversationId={id}
          assistantName={assistantName}
          running={running}
          focusTick={side.focusTick}
          remembered={historySearch}
          chat={pageBodyRef}
          floating={floating !== undefined}
          onGoTo={goToMessage}
          onClose={closeHistory}
        />
      )}
      {longTerm && (details || drawn === "details") && (
        <Activity mode={drawn === "details" ? "visible" : "hidden"}>
          <AssistantPanel
            client={client}
            conversationId={id}
            assistant={specialist?.id}
            name={assistantName ?? ""}
            running={running}
            projects={projects}
            assistants={assistants}
            models={models}
            onGoTo={goToMessage}
            onGoToDay={goToDay}
            onOpenRun={onSelectConversation ?? noop}
            onDeleted={onAssistantDeleted}
            onOpenAll={openAssistants}
            {...(floating ? { onClose: closeDetails } : {})}
          />
        </Activity>
      )}
      {/* Kept under the history: what was open in it, a file or a folder, is still open after. */}
      {session && (details || drawn === "details") && (
        <Activity mode={drawn === "details" ? "visible" : "hidden"}>
          <SessionDetails
            key={effectiveInfo.id}
            client={client}
            info={effectiveInfo}
            running={running}
            actionBusy={actionBusy}
            models={models}
            data={sessionInfo}
            refreshTick={sessionRefreshTick}
            loading={sessionLoading}
            asking={sessionAsking}
            failed={sessionFailed}
            tab={detailsTab}
            workspace={selectedWorkspace ?? sessionInfo?.activeWorkspace}
            onSelectWorkspace={setSelectedWorkspace}
            onTabChange={setDetailsTab}
            onRefresh={refreshSession}
            onSendPrompt={sendPromptText}
            onOpenMerge={setToMerge}
            onDone={finishTask}
            {...(floating ? { onClose: closeDetails } : {})}
          />
        </Activity>
      )}
    </>
  );

  return (
    <>
      <ConversationHeader
        client={client}
        status={status}
        info={effectiveInfo}
        id={id}
        title={title}
        session={session}
        readOnly={readOnly}
        specialist={specialist}
        projectTitle={projectTitle}
        sessionInfo={sessionInfo}
        sessionInfoStale={Boolean(selectedWorkspace && sessionInfo && sessionInfo.activeWorkspace !== selectedWorkspace)}
        isPrimaryWorkspace={!selectedWorkspace || selectedWorkspace === effectiveInfo?.cwd}
        running={running}
        actionBusy={actionBusy}
        merging={merging}
        collapsed={collapsed}
        details={panel === "details"}
        history={historyOpen}
        detailsToggleRef={detailsToggleRef}
        onToggleDetails={toggleDetails}
        onToggleHistory={historyOpen ? closeHistory : openHistory}
        onOpenDetailsOn={openDetailsOn}
        onSendPrompt={sendPromptText}
        onOpenMerge={setToMerge}
        onDone={finishTask}
        onReopen={reopenTask}
        onRename={onRename}
        onOpenSettings={onOpenSettings}
      />
      {errorBanner}

      <section ref={pageBodyRef} {...stylex.props(conversationStyles.pageBody)} aria-label={assistantName ?? effectiveInfo?.title ?? title}>
        <ResizablePanelGroup
          direction="horizontal"
          inert={floating !== undefined || undefined}
          xstyle={conversationStyles.sessionSplit}
          onLayout={(sizes) => {
            if (!panel || narrow) return;
            const right = sizes[1];
            if (typeof right === "number" && right >= 24 && right <= 65) {
              localStorage.setItem(DETAILS_SIZE_KEY, String(Math.round(right)));
            }
          }}
        >
          <ResizablePanel id="chat" defaultSize={drawn && !narrow ? 100 - detailsDefaultSize : 100} minSize={35}>
            {chatColumn}
          </ResizablePanel>
          {drawn && !narrow && (
            <>
              <ResizableHandle aria-label={panelLabel} />
              <ResizablePanel
                ref={paneRef}
                id="details"
                inert={!panel || undefined}
                xstyle={conversationStyles.sidePane}
                defaultSize={detailsDefaultSize}
                minSize={24}
                maxSize={65}
              >
                {sidePanel}
              </ResizablePanel>
            </>
          )}
        </ResizablePanelGroup>
        {narrow && (
          <SideDrawer
            open={panel !== undefined}
            label={panelLabel}
            container={pageBodyRef}
            // The history moves the focus itself, to the composer.
            finalFocus={panel === "details" ? detailsToggleRef : undefined}
            onClose={closeFloating}
          >
            {sidePanel}
          </SideDrawer>
        )}
      </section>

      {merges && (
        <MergePrDialog
          client={client}
          conversationId={id}
          workspace={sessionInfo?.activeWorkspace ?? selectedWorkspace}
          pr={merges}
          steps={mergesLive?.steps ?? []}
          onClose={closeMergeDialog}
          onMerged={refreshSession}
          onLook={refreshSessionQuiet}
          onSendPrompt={sendPromptText}
          onMergingChange={setMerging}
        />
      )}
    </>
  );
}
