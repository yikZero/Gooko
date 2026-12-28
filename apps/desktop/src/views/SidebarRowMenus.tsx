// The controls at the end of a sidebar row. They are most of what a row is made of, and a row's text changes far more
// often than they do: each is drawn again only when its own task or project is.
import { memo } from "react";
import { IconButton } from "@/components/ui/IconButton";
import { DropdownMenu, type MenuItem } from "@/components/ui/Menu";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconDotGrid1x3Horizontal, IconPlusLarge } from "@/icons/central";
import type { TaskInfo } from "../../../../src/protocol.ts";
import type { ConversationInfo, ProjectInfo } from "../client.ts";
import { useT } from "../i18n.ts";
import { projectMenuItems, type TaskMenuHandlers, taskMenuItems } from "./tasks/sidebarMenus.ts";

/** Which row's menu is open, as the row shows it. */
type OnMenuOpen = (id: string, open: boolean) => void;

function RowMenu({ id, label, tip, items, onOpen }: { id: string; label: string; tip: string; items: () => MenuItem[]; onOpen: OnMenuOpen }) {
  return (
    <DropdownMenu
      aria-label={label}
      align="end"
      onOpenChange={(open) => onOpen(id, open)}
      items={items}
      trigger={({ triggerProps }) => (
        <Tooltip content={tip} side="top">
          <IconButton icon={IconDotGrid1x3Horizontal} size="sm" label={label} title="" {...triggerProps} />
        </Tooltip>
      )}
    />
  );
}

export const TaskRowMenu = memo(function TaskRowMenu({
  task,
  session,
  menu,
  onOpen,
}: {
  task: TaskInfo;
  session: ConversationInfo | undefined;
  menu: TaskMenuHandlers;
  onOpen: OnMenuOpen;
}) {
  const t = useT();
  return (
    <RowMenu
      id={task.id}
      label={t("nav.rowMenu", { name: task.title })}
      tip={t("session.more")}
      items={() => taskMenuItems(t, task, session, menu)}
      onOpen={onOpen}
    />
  );
});

export const ProjectRowActions = memo(function ProjectRowActions({
  project,
  isLocal,
  onNewTask,
  onEditProject,
  onRevealInFinder,
  onOpen,
}: {
  project: ProjectInfo;
  isLocal: boolean;
  onNewTask: (project: string) => void;
  onEditProject: (id: string) => void;
  onRevealInFinder?: (path: string) => void;
  onOpen: OnMenuOpen;
}) {
  const t = useT();
  const label = t("nav.projectMenu", { project: project.title });
  return (
    <>
      <Tooltip content={t("tasks.new")} side="top">
        <IconButton icon={IconPlusLarge} size="sm" label={t("tasks.new")} title="" onClick={() => onNewTask(project.id)} />
      </Tooltip>
      <RowMenu
        id={project.id}
        label={label}
        tip={label}
        items={() => projectMenuItems(t, project, { isLocal, onEditProject, onRevealInFinder })}
        onOpen={onOpen}
      />
    </>
  );
});
