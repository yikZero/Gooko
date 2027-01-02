// The desktop window: pairing, then the workspace – the sidebar on the gray page and the page beside it, split by a hairline:
// Gooko main conversation, the tasks and their sessions, settings.

import * as stylex from "@stylexjs/stylex";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  Activity,
  addTransitionType,
  type CSSProperties,
  startTransition,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  ViewTransition,
} from "react";
import { FilePreviewHost } from "@/components/FilePreviewHost";
import { Button } from "@/components/ui/Button";
import { FullText } from "@/components/ui/FullText";
import { IconButton } from "@/components/ui/IconButton";
import { ContextMenu } from "@/components/ui/Menu";
import { Toaster, toast } from "@/components/ui/Toaster";
import { Tooltip, TooltipProvider } from "@/components/ui/Tooltip";
import { IconSidebarSimpleLeftWide } from "@/icons/central";
import { client } from "./appClient.ts";
import { type ConnectionStatus, isUnpaired, useClient } from "./client.ts";
import { buildMainContextItems } from "./components/ExternalLink.tsx";
import { modalIsOpen } from "./components/focusTrap.ts";
import { GookoIdentityContext, gookoIdentityOf } from "./components/GookoIdentity.tsx";
import { MentionContext } from "./components/MentionChip.tsx";
import { UnsavedDialog } from "./components/UnsavedDialog.tsx";
import { ClientActiveReporter, ReadMarker } from "./components/WindowFocusReporters.tsx";
import { draftStore } from "./drafts.ts";
import { useT } from "./i18n.ts";
import { isPrimaryModifier } from "./keys.ts";
import { lazyView, useViewsAhead } from "./lazyView.ts";
import { usePendingSelect } from "./linkHooks.ts";
import { useLocalPaused } from "./localService.ts";
import { mentionTargets } from "./mentions.ts";
import { messageSends } from "./messageSends.ts";
import { resetModels, useModels } from "./models.ts";
import { ASSISTANT_DETAILS_KEY } from "./views/conversation/detailsPanel.ts";
import { LocalPausedCard } from "./views/LocalPausedCard.tsx";
import "./theme.ts";
import { INBOX_ID } from "../../../src/shared/conversation-ids.ts";
import { homeIdOf } from "./navigation.ts";
import { syncNotificationAvatars } from "./notificationAvatars.ts";
import { PageHistory, samePage } from "./pageHistory.ts";
import { queryClient } from "./queryClient.ts";
import { createReplyPlacing } from "./replyPlacing.ts";
import { errorText, failureOf } from "./requestError.ts";
import { useSame } from "./sameRows.ts";
import { useSidebarPane } from "./sidebarPane.ts";
import { stopConversation } from "./takeBack.ts";
import { hasUnsaved, leave } from "./unsaved.ts";
import { soulDrafts } from "./views/assistant/soulDrafts.ts";
import { ConnectionBadge } from "./views/ConnectionBadge.tsx";
import { ConversationPage, clearLostSends } from "./views/ConversationPage.tsx";
import { clearExpandStore } from "./views/conversation/expandState.tsx";
import { clearScrollMemory, showLatest } from "./views/conversation/scrollMemory.ts";
import { askSessionAhead } from "./views/conversation/useSessionInfo.ts";
import { type Page, projectSectionId, Sidebar } from "./views/Sidebar.tsx";
import { snapshotQuery } from "./views/settings/queries.ts";
import { GettingStartedCard } from "./views/setup/GettingStartedCard.tsx";
import { SetupGate } from "./views/setup/SetupGate.tsx";
import { shellStyles } from "./views/shell.styles.ts";
import type { NewTaskSeed } from "./views/tasks/NewTaskDialog.tsx";
import { useTaskActions } from "./views/tasks/taskText.ts";
import { VersionGate } from "./views/VersionGate.tsx";
import { initWindowPauseSync } from "./visibility.ts";

const AssistantDialog = lazyView(() => import("./views/AssistantDialog.tsx").then((m) => m.AssistantDialog));
const CommandPalette = lazyView(() => import("./components/CommandPalette.tsx").then((m) => m.CommandPalette));
const Onboarding = lazyView(() => import("./views/Onboarding.tsx").then((m) => m.Onboarding), { ahead: false });
const ProjectDialog = lazyView(() => import("./views/ProjectDialog.tsx").then((m) => m.ProjectDialog));
const RenameTaskDialog = lazyView(() => import("./views/tasks/RenameTaskDialog.tsx").then((m) => m.RenameTaskDialog));
const SettingsPage = lazyView(() => import("./views/SettingsPage.tsx").then((m) => m.SettingsPage));
const NewTaskDialog = lazyView(() => import("./views/tasks/NewTaskDialog.tsx").then((m) => m.NewTaskDialog));
const TasksPage = lazyView(() => import("./views/tasks/TasksPage.tsx").then((m) => m.TasksPage));

const prefetchConversation = (id: string) => {
  client.prefetch(id);
  askSessionAhead(queryClient, client, id);
};

const LAST_PROJECT = "gooko.lastProject";

export function App() {
  const t = useT();
  const hasConnection = useClient(client, () => Boolean(client.connection));
  const status = useClient(client, () => client.status);
  const pendingPairLink = useClient(client, () => client.pendingPairLink);
  const unpaired = isUnpaired(status);
  useEffect(() => {
    const onOnline = () => window.gooko?.notifyOnline?.();
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, []);
  const sayNoRoom = useEffectEvent(() => toast.info(t("composer.replyNoRoom")));
  useEffect(() => {
    initWindowPauseSync();
    draftStore.setCloudPusher(async (conversation, text, updatedAt, files, quote) => {
      const fileIds = files.map((f) => ({ id: f.id, name: f.name }));
      await client.request("conversations.draft.save", { id: conversation, text, updatedAt, fileIds, ...(quote ? { quote } : {}) });
    });
    const replies = createReplyPlacing({ client, drafts: draftStore, bridge: window.gooko, onNoRoom: sayNoRoom });
    client.setDraftHandlers(
      (snapshot) => {
        draftStore.applyRemoteSnapshot(snapshot);
        replies.draftsCame();
      },
      (msg) => draftStore.applyRemoteDraft(msg.conversation, msg.text, msg.updatedAt, msg.files, msg.quote),
    );
    const stopSending = messageSends.start(client);
    return () => {
      stopSending();
      replies.stop();
      draftStore.setCloudPusher(undefined);
      client.setDraftHandlers(undefined, undefined);
    };
  }, []);
  // While already paired, an external gooko:// link never silently replaces the server: ask user to disconnect first.
  // Here and not in the workspace, which the first set-up holds back.
  useEffect(() => {
    if (unpaired || !pendingPairLink || !hasConnection) return;
    client.consumePairLink();
    toast.info(t("pair.disconnectFirst"));
  }, [unpaired, pendingPairLink, hasConnection, t]);
  const [justPaired, setJustPaired] = useState(false);
  const [hostStep, setHostStep] = useState(false);
  useEffect(() => {
    if (unpaired) {
      setJustPaired(true);
      resetModels();
      clearLostSends();
      clearExpandStore();
      clearScrollMemory();
      soulDrafts.clear();
      draftStore.clearAll();
      queryClient.clear();
    }
  }, [unpaired]);
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        {unpaired ? (
          <Onboarding client={client} status={status} pendingPairLink={pendingPairLink} onHostStep={setHostStep} />
        ) : (
          <VersionGate client={client} connected={status === "connected"}>
            <ClientActiveReporter client={client} connected={status === "connected"} />
            <SetupGate client={client} connected={status === "connected"} waitForFirstCheck={justPaired} hostStep={hostStep}>
              <Workspace status={status} />
            </SetupGate>
            <FilePreviewHost client={client} />
          </VersionGate>
        )}
        <Toaster />
        <FullText />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

function Workspace({ status }: { status: ConnectionStatus }) {
  const t = useT();
  const conversations = useClient(client, () => client.conversations);
  const projects = useClient(client, () => client.projects);
  const assistants = useClient(client, () => client.assistants);
  const tasks = useClient(client, () => client.tasks);
  const suggestions = useClient(client, () => client.suggestions);
  const taskCounts = useClient(client, () => client.taskCounts);
  const isLocal = useClient(client, () => client.isLocal);
  const localPaused = useLocalPaused(client);
  useViewsAhead();
  const showMembers = useClient(client, () => client.selfInfo?.user?.role === "owner");
  const error = useClient(client, () => client.error);
  const connected = status === "connected";
  const models = useModels(client, connected);
  // The list names the default an assistant follows. When that is changed elsewhere (another device, the admin), this
  // window sees only the assistants' models change.
  const assistantModels = useClient(client, () =>
    client.conversations
      .filter((c) => c.kind !== "session")
      .map((c) => `${c.id}:${c.model ?? ""}`)
      .join("\n"),
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: the change is the trigger
  useEffect(() => resetModels(), [assistantModels]);
  const [page, setPageState] = useState<Page>({ kind: "conversation", id: "" });
  const [keptConv, setKeptConv] = useState<Extract<Page, { kind: "conversation" }> | null>(null);
  const currentPageRef = useRef<Page>({ kind: "conversation", id: "" });
  const [pageHistory] = useState(() => new PageHistory({ kind: "conversation", id: "" }));
  const commitPage = useCallback((next: Page) => {
    const prev = currentPageRef.current;
    currentPageRef.current = next;
    const nextKept =
      next.kind === "conversation" && next.id
        ? next
        : next.kind === "settings" && prev.kind === "conversation" && prev.id
          ? // Discarded with what was written in a form of its panel.
            hasUnsaved()
            ? null
            : prev
          : next.kind === "settings"
            ? undefined
            : null;
    const transitionKind =
      next.kind === "settings" && prev.kind !== "settings"
        ? "settings-enter"
        : next.kind !== "settings" && prev.kind === "settings"
          ? "settings-exit"
          : next.kind === "settings" && prev.kind === "settings" && next.section !== prev.section
            ? "settings-nav"
            : next.kind === "tasks" && prev.kind !== next.kind
              ? "page-new"
              : null;
    const apply = () => {
      if (nextKept !== undefined) setKeptConv(nextKept);
      setPageState(next);
    };
    if (transitionKind) {
      startTransition(() => {
        addTransitionType(transitionKind);
        apply();
      });
    } else {
      apply();
    }
  }, []);
  /** Shows a page without asking about the one it takes the place of: for one that is gone. */
  const showPage = useCallback(
    (next: Page) => {
      pageHistory.visit(next);
      commitPage(next);
    },
    [commitPage, pageHistory],
  );
  /** A page of Settings goes with what is written in it; a conversation keeps its draft, but not a form opened in its panel. */
  const leavePage = useCallback((go: () => void) => (currentPageRef.current.kind === "settings" || hasUnsaved() ? leave(go) : go()), []);
  const setPage = useCallback(
    (next: Page) => {
      if (samePage(currentPageRef.current, next)) showPage(next);
      else leavePage(() => showPage(next));
    },
    [showPage, leavePage],
  );
  const navigateHistory = useCallback(
    (delta: -1 | 1) => {
      if (!pageHistory.canStep(delta)) return;
      leavePage(() => {
        const target = pageHistory.step(delta);
        if (target) commitPage(target);
      });
    },
    [commitPage, leavePage, pageHistory],
  );
  const backFromSettings = useCallback(() => leavePage(() => commitPage(pageHistory.leaveSettings())), [commitPage, leavePage, pageHistory]);
  const [addProjectOpen, setAddProjectOpen] = useState(false);
  const [newAssistant, setNewAssistant] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<{ readonly id: string; readonly title: string }>();
  const sidebar = useSidebarPane();
  const { folded: collapsed, resizing } = sidebar;
  const following = resizing && !sidebar.gliding;
  const [lastProject, setLastProject] = useState<string | undefined>(() => localStorage.getItem(LAST_PROJECT) ?? undefined);
  const selected = page.kind === "conversation" ? page.id : undefined;
  const current = conversations.find((c) => c.id === selected);

  const onGlobalKey = useEffectEvent((e: KeyboardEvent) => {
    if (e.isComposing || e.keyCode === 229) return;
    const modalOpen = modalIsOpen();
    if (e.key === "Escape" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
      // A form that took the Esc (cancelling an edit) marks it handled.
      if (page.kind === "settings" && !e.defaultPrevented && !commandOpen && !addProjectOpen && !modalOpen) {
        const active = document.activeElement;
        if (
          !active ||
          active === document.body ||
          !(active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || active instanceof HTMLSelectElement)
        ) {
          e.preventDefault();
          backFromSettings();
        }
      }
      return;
    }
    if (!isPrimaryModifier(e) || e.altKey) return;
    const key = e.key.toLowerCase();
    if (key === "k" && !e.shiftKey) {
      if (!commandOpen && modalOpen) return;
      e.preventDefault();
      setCommandOpen(!commandOpen);
    } else if (key === "n" && !e.shiftKey && !commandOpen && !addProjectOpen && !modalOpen) {
      e.preventDefault();
      setNewTask({});
    } else if (key === "," && !e.shiftKey && !commandOpen && !addProjectOpen && !modalOpen) {
      e.preventDefault();
      if (page.kind === "settings") backFromSettings();
      else setPage({ kind: "settings", section: "general" });
    } else if (key === "b" && !e.shiftKey && !commandOpen && !addProjectOpen && !modalOpen) {
      e.preventDefault();
      sidebar.toggle();
    } else if ((e.key === "[" || e.key === "]") && !e.shiftKey && !commandOpen && !addProjectOpen && !modalOpen) {
      e.preventDefault();
      navigateHistory(e.key === "[" ? -1 : 1);
    }
  });

  // Global shortcuts: ⌘K command palette; ⌘N new task; ⌘, settings; ⌘B sidebar; ⌘[/⌘] history; Esc exits settings.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => onGlobalKey(e);
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  // The open conversation is followed live, also one that is not in the list (a finished task's, a routine's run).
  useEffect(() => (selected ? client.subscribe(selected) : undefined), [selected]);
  // The inbox on screen is told, as the open conversation is by following it: what came back to it is seen there.
  const inboxOpen = page.kind === "tasks";
  useEffect(() => window.gooko?.setInboxOpen?.(inboxOpen), [inboxOpen]);
  // A notification click, a link or the Dock: open that conversation, or the inbox (also in a window opened for it).
  usePendingSelect(client, {
    open: (id) => {
      // What it told of is the latest reply, wherever the reader was in this conversation. The palette would cover it.
      showLatest(id);
      setCommandOpen(false);
      setPage(id === INBOX_ID ? { kind: "tasks" } : { kind: "conversation", id });
    },
    gone: () => toast.info(t("nav.linkGone")),
  });
  // The app menu's Settings… and Check for Updates… (electron/menu.ts); ⌘, itself stays with onGlobalKey above.
  useEffect(() => window.gooko?.onOpenSettings?.((section) => setPage({ kind: "settings", section })), [setPage]);
  // Before the list arrives there is no page; then it is the person's own Gooko.
  const homeId = homeIdOf(conversations);
  useEffect(() => {
    if (page.kind === "conversation" && !page.id && homeId) setPage({ kind: "conversation", id: homeId });
  }, [page, homeId, setPage]);
  // A removed project's settings page falls back to the Projects overview section.
  useEffect(() => {
    if (page.kind !== "settings") return;
    const pid = projectSectionId(page.section);
    if (pid && conversations.length > 0 && !projects.some((p) => p.id === pid)) {
      showPage({ kind: "settings", section: "projects" });
    }
  }, [page, projects, conversations.length, showPage]);

  const onOpenCommand = useCallback(() => setCommandOpen(true), []);
  const onCloseCommand = useCallback(() => setCommandOpen(false), []);
  const onOpenAddProject = useCallback(() => setAddProjectOpen(true), []);
  const onOpenAddAssistant = useCallback(() => setNewAssistant(true), []);
  // An assistant is changed in the panel beside its chat.
  const [detailsAsked, setDetailsAsked] = useState(0);
  const onOpenEditAssistant = useCallback(
    (id: string) => {
      localStorage.setItem(ASSISTANT_DETAILS_KEY, "1");
      setDetailsAsked((n) => n + 1);
      setPage({ kind: "conversation", id });
    },
    [setPage],
  );
  const onAssistantDeleted = useCallback(
    (id: string) => {
      const homeId = homeIdOf(client.conversations);
      setKeptConv((prev) => (prev?.id === id ? null : prev));
      pageHistory.forget(id, homeId);
      setPage({ kind: "conversation", id: homeId });
    },
    [setPage, pageHistory.forget],
  );
  const onOpenConversation = useCallback((id: string, title?: string) => setPage({ kind: "conversation", id, ...(title ? { title } : {}) }), [setPage]);
  const onEditProject = useCallback((id: string) => setPage({ kind: "settings", section: `project:${id}` }), [setPage]);
  const onOpenSettings = useCallback((section: Extract<Page, { kind: "settings" }>["section"]) => setPage({ kind: "settings", section }), [setPage]);
  const onStopConversation = useCallback((id: string) => {
    const conv = client.conversations.find((c) => c.id === id);
    if (conv?.setup === "preparing") {
      void client.request("sessions.setup.cancel", { id: id }).catch((reason) => {
        client.showError(failureOf(reason));
      });
      return;
    }
    void stopConversation(client, id);
  }, []);
  const taskActions = useTaskActions(client);
  // "New task": the one dialog a task starts from (⌘N, a project's "+", selected text, ⌘K).
  const [newTask, setNewTask] = useState<NewTaskSeed | null>(null);
  const [newTaskMounted, setNewTaskMounted] = useState(false);
  if (newTask && !newTaskMounted) setNewTaskMounted(true);
  const onNewTask = useCallback((project?: string) => setNewTask(project ? { project } : {}), []);
  const openNewTask = useCallback((seed?: NewTaskSeed) => setNewTask(seed ?? {}), []);
  const guide = useMemo(
    () => (
      <>
        <LocalPausedCard client={client} />
        <GettingStartedCard client={client} onPage={setPage} onNewTask={onNewTask} onAddProject={onOpenAddProject} />
      </>
    ),
    [setPage, onNewTask, onOpenAddProject],
  );
  const closeNewTask = useCallback(() => setNewTask(null), []);
  // Asked for by a link or the Dock: the dialog takes what is to be in it, also when it is open already.
  const newTaskAsked = useClient(client, () => client.pendingNewTask !== undefined);
  useEffect(() => {
    if (!newTaskAsked || !homeId || newTask) return;
    setCommandOpen(false);
    setNewTask({ who: homeId });
  }, [newTaskAsked, homeId, newTask]);
  const onOrderAssistants = useCallback(
    (conversationIds: string[]) =>
      client.request("assistants.reorder", { conversationIds }).catch((reason) => void toast.error(t("nav.orderNotSaved"), { description: errorText(reason) })),
    [t],
  );
  const onRevealInFinder = useCallback((path: string) => {
    void client.revealInFinder(path);
  }, []);
  const onRename = useCallback((id: string, title: string) => setRenameTarget({ id, title }), []);
  const onCreatedSession = useCallback(
    (id: string, project?: string) => {
      if (project) {
        localStorage.setItem(LAST_PROJECT, project);
        setLastProject(project);
      }
      setPage({ kind: "conversation", id });
    },
    [setPage],
  );
  const onSettingsSaved = useCallback(() => {
    resetModels();
  }, []);
  const buildWorkspaceContextItems = useCallback(
    (target: HTMLElement) =>
      buildMainContextItems(target, t, (text) =>
        openNewTask({
          text,
          ...(current?.project ? { project: current.project } : {}),
          ...(current?.kind === "assistant" ? { who: current.id } : {}),
        }),
      ),
    [t, openNewTask, current?.project, current?.kind, current?.id],
  );

  const offlineBadge =
    collapsed && status !== "connected" ? <ConnectionBadge status={status} paused={localPaused} onOpen={() => onOpenSettings("devices")} /> : null;
  const errorBanner = error ? (
    <div {...stylex.props(shellStyles.banner)} role="alert">
      <span>{error}</span>
      <Button size="sm" variant="ghost" xstyle={shellStyles.bannerDismiss} onClick={() => client.dismissError()}>
        {t("chat.dismiss")}
      </Button>
    </div>
  ) : null;

  const mainConversation = useMemo(() => conversations.find((c) => c.id === homeId), [conversations, homeId]);
  const gookoIdentity = useSame(useMemo(() => gookoIdentityOf(mainConversation), [mainConversation]));
  useEffect(() => {
    syncNotificationAvatars(mainConversation, assistants);
  }, [mainConversation, assistants]);
  useEffect(() => {
    if (!connected) return;
    // A page that asked while the connection was gone shows why it failed: ask again for what is on screen.
    void queryClient.refetchQueries({ type: "active", predicate: (query) => query.state.status === "error" }, { cancelRefetch: false });
    // Also the settings snapshot, so Settings opens on it.
    void queryClient.query(snapshotQuery(client)).catch(() => {});
  }, [connected]);
  const mentions = useMemo(
    () => ({ targets: mentionTargets(assistants, homeId, gookoIdentity.name), onOpen: onOpenConversation }),
    [assistants, homeId, gookoIdentity.name, onOpenConversation],
  );

  // Keep the most recent conversation alive inside React <Activity mode="hidden"> while visiting Settings so returning
  // via Esc / ⌘, restores TipTap cursor, open process accordions, and scroll position with zero remount cost.
  const activeConvPage = page.kind === "conversation" ? page : page.kind === "settings" && keptConv ? keptConv : null;
  const activeConvInfo = activeConvPage ? conversations.find((c) => c.id === activeConvPage.id) : undefined;
  const [renameMounted, setRenameMounted] = useState(false);
  if (renameTarget && !renameMounted) setRenameMounted(true);

  const shell = (
    <div
      ref={sidebar.shellRef}
      {...stylex.props(
        shellStyles.shell,
        collapsed && shellStyles.shellCollapsed,
        resizing && shellStyles.shellResizing,
        following && shellStyles.shellFollowing,
      )}
      data-collapsed={collapsed || undefined}
      data-resizing={resizing || undefined}
      style={{ "--gooko-side-w": `${sidebar.width}px` } as CSSProperties}
    >
      <ReadMarker client={client} connected={connected} conversationId={current?.id} unread={Boolean(current?.unread)} />
      <Sidebar
        page={page}
        conversations={conversations}
        projects={projects}
        assistants={assistants}
        status={status}
        isLocal={isLocal}
        localPaused={localPaused}
        showMembers={showMembers}
        width={sidebar.width}
        resizing={resizing}
        collapsed={collapsed}
        tasks={tasks}
        taskCounts={taskCounts}
        homeId={homeId}
        onTaskDone={taskActions.done}
        onTaskPark={taskActions.park}
        onTaskUnpark={taskActions.unpark}
        onNewTask={onNewTask}
        onPage={setPage}
        onBackFromSettings={backFromSettings}
        onOpenCommand={onOpenCommand}
        onOrderAssistants={onOrderAssistants}
        onEditAssistant={onOpenEditAssistant}
        onAddProject={onOpenAddProject}
        onEditProject={onEditProject}
        onStopConversation={onStopConversation}
        onRename={onRename}
        onRevealInFinder={onRevealInFinder}
        onResizeStart={sidebar.onResizeStart}
        onResizeReset={sidebar.reset}
        onPrefetch={prefetchConversation}
        onResizeStep={sidebar.step}
        guide={guide}
      />
      <ContextMenu aria-label="Gooko" items={buildWorkspaceContextItems}>
        <main {...stylex.props(shellStyles.main)}>
          {activeConvPage && (
            <Activity mode={page.kind === "conversation" ? "visible" : "hidden"}>
              <ConversationPage
                key={activeConvPage.id}
                client={client}
                status={status}
                errorBanner={errorBanner}
                id={activeConvPage.id}
                info={activeConvInfo}
                title={activeConvPage.title}
                jumpSeq={activeConvPage.jumpSeq}
                jumpNonce={activeConvPage.jumpNonce}
                models={models}
                collapsed={collapsed}
                onRename={onRename}
                onOpenSettings={onOpenSettings}
                onSelectConversation={onOpenConversation}
                detailsAsked={detailsAsked}
                onAssistantDeleted={onAssistantDeleted}
              />
            </Activity>
          )}
          {page.kind !== "conversation" && (
            <ViewTransition
              default="none"
              enter={{ "settings-enter": "vt-fade", "page-new": "vt-fade", default: "none" }}
              exit={{ "settings-exit": "vt-fade", default: "none" }}
              update={{ "settings-nav": "vt-fade", "settings-enter": "vt-fade", "settings-exit": "vt-fade", "page-new": "vt-fade", default: "none" }}
            >
              <div {...stylex.props(shellStyles.pageCol)}>
                <header data-drag-region="" {...stylex.props(shellStyles.pageHead, shellStyles.pageHeadBare, collapsed && shellStyles.pageHeadCollapsed)}>
                  {offlineBadge}
                  <div {...stylex.props(shellStyles.pageTitle)} />
                </header>
                {errorBanner}
                {page.kind === "tasks" && (
                  <TasksPage
                    client={client}
                    tasks={tasks}
                    suggestions={suggestions}
                    assistants={assistants}
                    homeId={homeId}
                    onOpenConversation={onOpenConversation}
                    onRename={onRename}
                  />
                )}
                {page.kind === "settings" && (
                  <SettingsPage
                    client={client}
                    status={status}
                    section={page.section}
                    projects={projects}
                    assistants={assistants}
                    models={models}
                    onSelectSection={onOpenSettings}
                    onOpenConversation={onOpenConversation}
                    onAddAssistant={onOpenAddAssistant}
                    onEditAssistant={onOpenEditAssistant}
                    onAddProject={onOpenAddProject}
                    onSaved={onSettingsSaved}
                  />
                )}
              </div>
            </ViewTransition>
          )}
        </main>
      </ContextMenu>
      {/* Last, or the header under it would drag the window instead of taking the click. */}
      <Tooltip content={t(collapsed ? "nav.expand" : "nav.collapse")} shortcut="⌘B" side="bottom">
        <IconButton
          icon={IconSidebarSimpleLeftWide}
          label={t(collapsed ? "nav.expand" : "nav.collapse")}
          title=""
          xstyle={[shellStyles.sideToggle, collapsed && shellStyles.sideToggleFolded, following && shellStyles.shellFollowing]}
          onClick={sidebar.toggle}
        />
      </Tooltip>
      {newTaskMounted && (
        <NewTaskDialog
          client={client}
          opened={newTask}
          homeId={homeId}
          models={models}
          contextProject={current?.project ?? lastProject}
          contextAssistant={current?.kind === "assistant" ? current.id : undefined}
          onClose={closeNewTask}
          onStarted={onCreatedSession}
          onAddProject={onOpenAddProject}
          onEditProject={onEditProject}
          onOpenModels={() => onOpenSettings("models")}
        />
      )}
      {renameMounted && <RenameTaskDialog client={client} task={renameTarget} onClose={() => setRenameTarget(undefined)} />}
      {commandOpen && (
        <CommandPalette
          client={client}
          conversations={conversations}
          projects={projects}
          assistants={assistants}
          onClose={onCloseCommand}
          onPage={setPage}
          onNewTask={openNewTask}
        />
      )}
      {newAssistant && (
        <AssistantDialog
          client={client}
          onClose={() => setNewAssistant(false)}
          onCreated={(created) => {
            setNewAssistant(false);
            setPage({ kind: "conversation", id: created.conversationId });
          }}
        />
      )}
      {addProjectOpen && (
        <ProjectDialog
          client={client}
          projects={projects}
          onClose={() => setAddProjectOpen(false)}
          onAdded={(id) => {
            setAddProjectOpen(false);
            setPage({ kind: "settings", section: `project:${id}` });
          }}
        />
      )}
      <UnsavedDialog />
    </div>
  );
  return (
    <GookoIdentityContext value={gookoIdentity}>
      <MentionContext value={mentions}>{shell}</MentionContext>
    </GookoIdentityContext>
  );
}
