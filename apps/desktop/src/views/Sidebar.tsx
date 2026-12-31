// The sidebar: search first, then the inbox, the assistants and the projects (SidebarTasks.tsx).

import * as stylex from "@stylexjs/stylex";
import {
  type ComponentPropsWithRef,
  memo,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  ViewTransition,
} from "react";
import { Badge } from "@/components/ui/Badge";
import { Kbd } from "@/components/ui/Kbd";
import { ContextMenu, type ContextMenuItem } from "@/components/ui/Menu";
import { Spinner } from "@/components/ui/Spinner";
import type { XStyle } from "@/components/ui/sx";
import { Tooltip } from "@/components/ui/Tooltip";
import { useOrderInFlight, useReorder } from "@/components/ui/useReorder";
import { IconFolderAddRight, IconInbox, IconMagnifyingGlass, IconPencil, IconPlusLarge, IconSettingsGear2, IconStopCircle } from "@/icons/central";
import type { TaskCounts, TaskInfo } from "../../../../src/protocol.ts";
import { cut } from "../../../../src/shared/message-format.ts";
import type { AssistantInfo, ConnectionStatus, ConversationInfo, ProjectInfo } from "../client.ts";
import { useGookoIdentity } from "../components/GookoIdentity.tsx";
import { AssistantAvatar, SpecialistAvatar } from "../components/StatusMark.tsx";
import { useFocused } from "../components/WindowFocusReporters.tsx";
import { draftStore, useDraftRevision } from "../drafts.ts";
import { connectionStatusKey, connectionTone } from "../format.ts";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import type { Page, SettingsSection } from "../navigation.ts";
import { projectSectionId } from "../navigation.ts";
import { inOrder, inPlace } from "../rowOrder.ts";
import { SIDEBAR_MAX, SIDEBAR_MIN } from "../sidebarPane.ts";
import { ago } from "../time.ts";
import { getRelativeClockTick, subscribeRelativeClock } from "../visibility.ts";
import { UpdateBanner } from "./UpdateBanner.tsx";

export { type Page, projectSectionId, type SettingsSection };

import { styles } from "./Sidebar.styles.ts";
import { SidebarTasks } from "./SidebarTasks.tsx";
import { SettingsSidebarNav } from "./settings/SettingsSidebarNav.tsx";
import { copyLinkItem, projectMenuItems, type TaskMenuHandlers, taskMenuItems } from "./tasks/sidebarMenus.ts";
import { RowMarkSlot } from "./tasks/TaskRow.tsx";
import { markText } from "./tasks/taskReasons.ts";

const COLLAPSED_KEY = "gooko.collapsedFolders";
/** More than fits in the widest sidebar: a screen reader reads all of a row, not only what is seen of it. */
const PREVIEW_CHARS = 120;

function RelativeTime({ at }: { at: number }) {
  useSyncExternalStore(subscribeRelativeClock, getRelativeClockTick);
  return <>{ago(at)}</>;
}

interface AssistantRowProps extends Pick<ComponentPropsWithRef<"button">, "draggable" | "onDragStart" | "onDragEnd" | "onKeyDown" | "style"> {
  readonly info: ConversationInfo;
  readonly name: string;
  readonly avatar: ReactNode;
  /** What it last said. */
  readonly line?: string;
  readonly selected: boolean;
  readonly onOpen: (id: string) => void;
  readonly xstyle?: XStyle;
}

/** An assistant, in two lines: its name and when it last said something; what that was (or what waits to be sent) and its mark. */
function AssistantRow({
  info,
  name,
  avatar,
  line,
  selected,
  onOpen,
  xstyle,
  ...rest
}: AssistantRowProps & { "data-main-assistant"?: string; "data-assistant-id"?: string }) {
  const t = useT();
  const says = info.mark && markText(info.mark, t);
  const draft = selected ? undefined : draftStore.draftPreview(info.id);
  const text = draft ?? line;
  return (
    <button
      type="button"
      {...stylex.props(styles.navItem, styles.navAssistant, selected && styles.navAssistantCurrent, xstyle)}
      {...rest}
      data-conversation-id={info.id}
      data-unread={info.unread || undefined}
      aria-description={says}
      aria-current={selected ? "page" : undefined}
      onClick={() => onOpen(info.id)}
    >
      {avatar}
      <span {...stylex.props(styles.navLines)}>
        <span {...stylex.props(styles.navTop)}>
          <span {...stylex.props(styles.navTitle, styles.navAssistantTitle)}>{name}</span>
          <span {...stylex.props(styles.navMeta, styles.navAssistantTime)}>
            <RelativeTime at={info.updatedAt} />
          </span>
        </span>
        {(text || info.mark) && (
          <span {...stylex.props(styles.navSecond)}>
            {/* A glimpse of what the row opens, cut on purpose: `FullText` stays out of it. */}
            <span {...stylex.props(styles.navSub)} data-tip="">
              {draft && <span {...stylex.props(styles.navDraftTag)}>[{t("nav.draft")}]</span>}
              {text && cut(text, PREVIEW_CHARS)}
            </span>
            {info.mark && (
              <span title={says}>
                <RowMarkSlot mark={info.mark} />
              </span>
            )}
          </span>
        )}
      </span>
    </button>
  );
}

function readStringList(key: string): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? "[]") as unknown;
    return Array.isArray(parsed) ? Array.from(new Set(parsed.filter((item): item is string => typeof item === "string"))) : [];
  } catch {
    return [];
  }
}

function writeStringList(key: string, items: string[]) {
  try {
    localStorage.setItem(key, JSON.stringify(items));
  } catch {
    // Ignore storage quota or private-mode failures.
  }
}

export interface SidebarProps {
  page: Page;
  conversations: readonly ConversationInfo[];
  projects: readonly ProjectInfo[];
  assistants: readonly AssistantInfo[];
  status: ConnectionStatus;
  isLocal: boolean;
  /** Settings shows the members page (the owner, on a server that takes members). */
  showMembers?: boolean;
  width: number;
  resizing: boolean;
  collapsed?: boolean;
  /** The person's tasks: what the list shows. */
  tasks: readonly TaskInfo[];
  taskCounts: TaskCounts;
  homeId: string;
  onTaskDone: (task: TaskInfo) => Promise<unknown>;
  onTaskPark: (task: TaskInfo, until: number, note?: string) => void;
  onTaskUnpark: (task: TaskInfo) => void;
  /** Opens "New task", with a project named when it is asked for from one. */
  onNewTask: (project?: string) => void;
  onPage: (page: Page) => void;
  onBackFromSettings: () => void;
  onOpenCommand: () => void;
  /** Keeps the order the assistants were put in, by conversation; done once the server has it, or could not take it. */
  onOrderAssistants: (conversationIds: string[]) => Promise<unknown>;
  /** With its conversation. */
  onEditAssistant: (conversationId: string) => void;
  onAddProject: () => void;
  onEditProject: (id: string) => void;
  onStopConversation: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onRevealInFinder?: (path: string) => void;
  onResizeStart: (e: ReactPointerEvent<HTMLElement>) => void;
  onResizeReset: () => void;
  onResizeStep: (delta: number) => void;
  /** The pointer (or focus) rests on a conversation: load it ahead of the click. */
  onPrefetch?: (id: string) => void;
  /** This computer's server is turned off. */
  localPaused: boolean;
  /** Notices and the getting-started guide, at the foot above Settings. */
  guide?: ReactNode;
}

export const Sidebar = memo(function Sidebar({
  page,
  conversations,
  projects,
  assistants,
  status,
  isLocal,
  showMembers,
  width,
  resizing,
  collapsed: sidebarCollapsed = false,
  tasks,
  taskCounts,
  homeId,
  onTaskDone,
  onTaskPark,
  onTaskUnpark,
  onNewTask,
  onPage,
  onBackFromSettings,
  onOpenCommand,
  onOrderAssistants,
  onEditAssistant,
  onAddProject,
  onEditProject,
  onStopConversation,
  onRename,
  onRevealInFinder,
  onResizeStart,
  onResizeReset,
  onResizeStep,
  guide,
  localPaused,
  onPrefetch,
}: SidebarProps) {
  // Resting on a conversation for a moment loads it (passing over the list doesn't), so it opens with its messages.
  const prefetchRef = useRef<{ id?: string; timer?: ReturnType<typeof setTimeout> }>({});
  const prefetchFrom = useCallback(
    (target: EventTarget | null) => {
      const id = target instanceof Element ? target.closest<HTMLElement>("[data-conversation-id]")?.dataset.conversationId : undefined;
      const pending = prefetchRef.current;
      if (id === pending.id) return;
      clearTimeout(pending.timer);
      prefetchRef.current = { id, timer: id && onPrefetch ? setTimeout(() => onPrefetch(id), 80) : undefined };
    },
    [onPrefetch],
  );
  const t = useT();
  const selected = page.kind === "conversation" ? page.id : undefined;
  useDraftRevision(selected);
  const [collapsed, setCollapsed] = useState<string[]>(() => readStringList(COLLAPSED_KEY));

  const toggle = useCallback((id: string) => {
    setCollapsed((prev) => {
      const next = prev.includes(id) ? prev.filter((c) => c !== id) : [...prev, id];
      writeStringList(COLLAPSED_KEY, next);
      return next;
    });
  }, []);

  const main = conversations.find((c) => c.kind === "main");
  const own = useGookoIdentity();
  const [movedTo, moveAssistants] = useOrderInFlight(onOrderAssistants);
  const assistantRows = useMemo(() => {
    const byId = new Map(conversations.map((c) => [c.id, c]));
    const rows = [...(main ? [main] : []), ...assistants.flatMap((a) => byId.get(a.conversationId) ?? [])];
    return movedTo ? inOrder(inPlace(rows), movedTo) : inPlace(rows);
  }, [main, assistants, conversations, movedTo]);
  const assistantOrder = useReorder(
    assistantRows.map((c) => c.id),
    moveAssistants,
  );

  const [finishing, setFinishing] = useState<readonly string[]>([]);
  const finishingRef = useRef<readonly string[]>([]);
  const finishTask = useCallback(
    (task: TaskInfo) => {
      if (finishingRef.current.includes(task.id)) return;
      finishingRef.current = [...finishingRef.current, task.id];
      setFinishing(finishingRef.current);
      void onTaskDone(task).finally(() => {
        finishingRef.current = finishingRef.current.filter((id) => id !== task.id);
        setFinishing(finishingRef.current);
      });
    },
    [onTaskDone],
  );
  const taskMenu = useMemo<TaskMenuHandlers>(
    () => ({
      isLocal,
      onDone: finishTask,
      onPark: onTaskPark,
      onUnpark: onTaskUnpark,
      onRename,
      onStop: onStopConversation,
      onRevealInFinder,
    }),
    [isLocal, finishTask, onTaskPark, onTaskUnpark, onRename, onStopConversation, onRevealInFinder],
  );
  const isSettings = page.kind === "settings";
  useEffect(() => {
    if (isSettings) prefetchFrom(null);
  }, [isSettings, prefetchFrom]);
  useEffect(() => () => prefetchFrom(null), [prefetchFrom]);

  const [listScrolled, setListScrolled] = useState(false);
  // Opened from elsewhere (search, a notification, just created), its row can be out of view.
  const listRef = useRef<HTMLDivElement>(null);
  const selectedListed = conversations.some((c) => c.id === selected);
  // biome-ignore lint/correctness/useExhaustiveDependencies: when another row becomes the current one
  useEffect(() => {
    listRef.current?.querySelector("[aria-current=page]")?.scrollIntoView({ block: "nearest" });
  }, [selected, selectedListed]);

  const buildContextItems = useCallback(
    (target: HTMLElement): ContextMenuItem[] => {
      if (target.closest<HTMLElement>("[data-main-assistant]") && main) {
        return [
          ...(main.running ? [{ label: t("nav.stop"), icon: IconStopCircle, onSelect: () => onStopConversation(main.id) }] : []),
          { label: t("assistants.edit"), icon: IconPencil, onSelect: () => onEditAssistant(main.id) },
          copyLinkItem(t, main.id),
        ];
      }
      const assistantId = target.closest<HTMLElement>("[data-assistant-id]")?.dataset.assistantId;
      if (assistantId) {
        const a = assistants.find((item) => item.id === assistantId);
        const conv = a ? conversations.find((c) => c.id === a.conversationId) : undefined;
        if (!a || !conv) return [];
        return [
          ...(conv.running ? [{ label: t("nav.stop"), icon: IconStopCircle, onSelect: () => onStopConversation(conv.id) }] : []),
          { label: t("assistants.edit"), icon: IconPencil, onSelect: () => onEditAssistant(a.conversationId) },
          copyLinkItem(t, a.conversationId),
        ];
      }
      const taskId = target.closest<HTMLElement>("[data-task-id]")?.dataset.taskId;
      const task = taskId ? tasks.find((item) => item.id === taskId) : undefined;
      if (task) {
        const session = conversations.find((c) => c.id === task.id);
        return taskMenuItems(t, task, session, taskMenu);
      }
      const projectId = target.closest<HTMLElement>("[data-project-id]")?.dataset.projectId;
      if (projectId) {
        const p = projects.find((item) => item.id === projectId);
        if (!p) return [];
        return projectMenuItems(t, p, { isLocal, onEditProject, onRevealInFinder, onNewTask });
      }
      return [
        { label: t("tasks.new"), icon: IconPlusLarge, shortcut: "⌘N", onSelect: () => onNewTask() },
        { label: t("nav.addProject"), icon: IconFolderAddRight, onSelect: onAddProject },
      ];
    },
    [
      main,
      assistants,
      conversations,
      projects,
      tasks,
      taskMenu,
      isLocal,
      onRevealInFinder,
      onStopConversation,
      onEditProject,
      onAddProject,
      onEditAssistant,
      onNewTask,
      t,
    ],
  );

  // The inbox has one number: what is stopped on the person. New replies have their dots below; the tooltip counts them.
  const onInbox = page.kind === "tasks";
  const inboxCounts = [
    taskCounts.waiting > 0 && t("nav.inboxWaiting", { count: taskCounts.waiting }),
    taskCounts.news > 0 && t("nav.inboxNews", { count: taskCounts.news }),
  ].filter((count) => count !== false);

  const connectionLabel = t(connectionStatusKey(status, localPaused));
  const connBadge =
    status === "connected" ? null : localPaused ? (
      <Badge size="sm" dot>
        {connectionLabel}
      </Badge>
    ) : (
      <Badge
        size="sm"
        tone={connectionTone(status)}
        icon={status === "connecting" ? <Spinner size={11} /> : undefined}
        dot={status !== "connecting"}
        live={status === "offline"}
      >
        {connectionLabel}
      </Badge>
    );

  return (
    // Not while its edge is dragged: an inert edge would let go of the pointer, and it may still be dragged open again.
    <Side folded={sidebarCollapsed && !resizing}>
      <div {...stylex.props(styles.clip)}>
        <div {...stylex.props(styles.content)}>
          <div data-drag-region="" {...stylex.props(styles.head)} />
          {!isSettings && (
            <div {...stylex.props(styles.inboxWrap)}>
              <button type="button" data-shot="nav-search" {...stylex.props(styles.search)} aria-haspopup="dialog" onClick={onOpenCommand}>
                <span {...stylex.props(styles.leadSlot)} aria-hidden="true">
                  <Icon icon={IconMagnifyingGlass} />
                </span>
                <span {...stylex.props(styles.navTitle)}>{t("nav.searchField")}</span>
                <Kbd keys={["mod", "K"]} xstyle={styles.searchKeys} />
              </button>
              <Tooltip content={inboxCounts.map((count) => <div key={count}>{count}</div>)} side="right" disabled={inboxCounts.length === 0}>
                <button
                  type="button"
                  data-shot="nav-inbox"
                  {...stylex.props(styles.navItem, onInbox && styles.navItemCurrent)}
                  aria-current={onInbox ? "page" : undefined}
                  aria-description={inboxCounts.join(t("common.factJoin")) || undefined}
                  onClick={() => onPage({ kind: "tasks" })}
                >
                  <span {...stylex.props(styles.leadSlot)} aria-hidden="true">
                    <Icon icon={IconInbox} className={stylex.props(styles.navItemIcon, onInbox && styles.navItemIconCurrent).className} />
                  </span>
                  <span {...stylex.props(styles.navTitle)}>{t("nav.inbox")}</span>
                  {taskCounts.waiting > 0 && (
                    <span aria-hidden="true" {...stylex.props(styles.inboxCount)}>
                      {taskCounts.waiting}
                    </span>
                  )}
                </button>
              </Tooltip>
            </div>
          )}
          {isSettings ? (
            <ViewTransition
              key="settings"
              default="none"
              enter={{ "settings-enter": "vt-fade", default: "none" }}
              exit={{ "settings-exit": "vt-fade", default: "none" }}
            >
              <SettingsSidebarNav section={page.section} onBack={onBackFromSettings} onPage={onPage} showMembers={showMembers} devicesBadge={connBadge} />
            </ViewTransition>
          ) : (
            <ViewTransition
              key="main"
              default="none"
              enter={{ "settings-exit": "vt-fade", default: "none" }}
              exit={{ "settings-enter": "vt-fade", default: "none" }}
            >
              <ContextMenu aria-label="Gooko" items={buildContextItems}>
                <nav
                  key="main"
                  {...stylex.props(styles.mainPane)}
                  aria-label="Gooko"
                  onPointerOver={(e) => prefetchFrom(e.target)}
                  onPointerLeave={() => prefetchFrom(null)}
                  onFocus={(e) => prefetchFrom(e.target)}
                  onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && prefetchFrom(null)}
                >
                  <div
                    ref={listRef}
                    {...stylex.props(styles.listScroll, listScrolled && styles.listScrolled)}
                    onScroll={(e) => setListScrolled(e.currentTarget.scrollTop > 0)}
                    // All of the list, so that one let go of a little past the last assistant still lands where it shows.
                    {...assistantOrder.list}
                  >
                    {assistantRows.length > 0 && (
                      <section aria-label={t("nav.assistant")} {...stylex.props(styles.assistantsBlock)}>
                        <div {...stylex.props(styles.label, styles.labelAssistants)}>{t("nav.assistant")}</div>
                        {assistantRows.map((conv) => {
                          const specialist = assistants.find((a) => a.conversationId === conv.id);
                          return (
                            <AssistantRow
                              key={conv.id}
                              {...(specialist ? { "data-assistant-id": specialist.id } : { "data-main-assistant": "" })}
                              info={conv}
                              name={specialist?.name ?? (conv.title || own.name)}
                              avatar={
                                specialist ? <SpecialistAvatar id={specialist.id} name={specialist.name} avatar={specialist.avatar} /> : <AssistantAvatar />
                              }
                              line={conv.preview || specialist?.description}
                              selected={selected === conv.id}
                              onOpen={(id) => onPage({ kind: "conversation", id })}
                              {...assistantOrder.row}
                              {...assistantOrder.grip(conv.id)}
                              xstyle={assistantOrder.look(conv.id)}
                              style={assistantOrder.shift(conv.id)}
                              // With ⌥, as ↑ and ↓ alone go from row to row in the projects under them.
                              onKeyDown={(e) => e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && assistantOrder.onArrow(e, conv.id)}
                            />
                          );
                        })}
                      </section>
                    )}

                    <SidebarTasks
                      page={page}
                      tasks={tasks}
                      conversations={conversations}
                      projects={projects}
                      assistants={assistants}
                      homeId={homeId}
                      menu={taskMenu}
                      onPage={onPage}
                      folded={collapsed}
                      onFold={toggle}
                      finishing={finishing}
                      onNewTask={onNewTask}
                      onAddProject={onAddProject}
                      onEditProject={onEditProject}
                    />
                  </div>
                </nav>
              </ContextMenu>
            </ViewTransition>
          )}
          {!isSettings && (
            <div {...stylex.props(styles.foot)}>
              <UpdateBanner onOpenNotes={() => onPage({ kind: "settings", section: "about" })} />
              {guide}
              <div {...stylex.props(styles.footRow)}>
                <button
                  type="button"
                  data-shot="nav-settings"
                  {...stylex.props(styles.navItem, styles.footSettings)}
                  onClick={() => onPage({ kind: "settings", section: "general" })}
                >
                  <span {...stylex.props(styles.leadSlot)} aria-hidden="true">
                    <Icon icon={IconSettingsGear2} className={stylex.props(styles.navItemIcon).className} />
                  </span>
                  <span {...stylex.props(styles.navTitle)}>{t("nav.settings")}</span>
                </button>
                {/* The card over it says it, and has the button. */}
                {connBadge && !localPaused && (
                  <Tooltip content={connectionLabel} side="top">
                    <button type="button" {...stylex.props(styles.footStatus)} onClick={() => onPage({ kind: "settings", section: "devices" })}>
                      {connBadge}
                    </button>
                  </Tooltip>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
      <hr
        {...stylex.props(styles.resize, resizing && styles.resizeActive)}
        aria-orientation="vertical"
        aria-label={t("nav.resize")}
        aria-valuemin={SIDEBAR_MIN}
        aria-valuemax={SIDEBAR_MAX}
        aria-valuenow={Math.round(width)}
        tabIndex={0}
        data-active={resizing || undefined}
        onPointerDown={onResizeStart}
        onDoubleClick={onResizeReset}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") {
            e.preventDefault();
            onResizeStep(e.shiftKey ? -24 : -12);
          } else if (e.key === "ArrowRight") {
            e.preventDefault();
            onResizeStep(e.shiftKey ? 24 : 12);
          } else if (e.key === "Home") {
            e.preventDefault();
            onResizeStep(SIDEBAR_MIN - width);
          } else if (e.key === "End") {
            e.preventDefault();
            onResizeStep(SIDEBAR_MAX - width);
          }
        }}
      />
    </Side>
  );
});

/** The sidebar's own box. Apart from its content, so that going to another window and back draws only this again. */
function Side({ folded, children }: { folded: boolean; children: ReactNode }) {
  const inFront = useFocused();
  return (
    <aside {...stylex.props(styles.side, !inFront && styles.sideBehind)} inert={folded || undefined} aria-hidden={folded || undefined}>
      {children}
    </aside>
  );
}
