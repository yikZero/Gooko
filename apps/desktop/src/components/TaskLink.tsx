// A task named in a reply (`gooko://tasks/<id>`): its title as it is now and whether it is finished, opening its conversation.
import * as stylex from "@stylexjs/stylex";
import type { KeyboardEvent, ReactNode } from "react";
import { HoverCard } from "@/components/ui/HoverCard";
import { colors, fontSize, lineHeight, radii } from "@/theme/tokens.stylex";
import type { TaskInfo } from "../../../../src/protocol.ts";
import type { GookoClient } from "../client.ts";
import { useClient } from "../clientHooks.ts";
import { useT } from "../i18n.ts";
import { homeIdOf } from "../navigation.ts";
import { ago } from "../time.ts";
import { useTaskListName, useTaskText } from "../views/tasks/taskText.ts";
import { InlineMark, InlineTaskMark } from "./LinkBrandIcon.tsx";
import { useMentions } from "./MentionChip.tsx";
import { mediaStyles } from "./media.styles.ts";
import { PrMark } from "./PrMark.tsx";

/**
 * `words` are the link's own. A task that is not among the ones the client has was finished a while ago if the server
 * `checked` the text (src/tasks/links.ts), and may be anyone's or none if not: then only the words stay.
 * `preview`: resting on it shows where the task stands, unless the text is in such a card itself.
 */
export function TaskLink({
  client,
  id,
  checked,
  preview,
  gap,
  words,
}: {
  client: GookoClient;
  id: string;
  checked: boolean;
  preview: boolean;
  gap: ReactNode;
  words: ReactNode;
}) {
  const t = useT();
  const { onOpen } = useMentions();
  const task = useClient(client, () => client.tasks.find((item) => item.id === id));
  if (!onOpen || (!task && !checked)) return <span>{words}</span>;
  const done = !task || task.attention === "done";
  const open = () => onOpen(id, task?.title);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    open();
  };
  const link = (
    // biome-ignore lint/a11y/useSemanticElements: it opens a page of the app, there is no address for an anchor
    <span
      role="link"
      tabIndex={0}
      aria-description={done ? t("tasks.reason.done") : undefined}
      {...stylex.props(mediaStyles.fileLink)}
      onClick={open}
      onKeyDown={onKeyDown}
    >
      <InlineMark>
        <InlineTaskMark done={done} />
      </InlineMark>
      {task?.title ?? words}
    </span>
  );
  return (
    <>
      {gap}
      {task && preview ? (
        <HoverCard xstyle={styles.card} content={<TaskGlance client={client} task={task} />}>
          {link}
        </HoverCard>
      ) : (
        link
      )}
    </>
  );
}

/** Where the task stands without opening it: whose move it is, its pull request, when it last moved, and what it is on. */
function TaskGlance({ client, task }: { client: GookoClient; task: TaskInfo }) {
  const assistants = useClient(client, () => client.assistants);
  const pr = useClient(client, () => client.conversations.find((item) => item.id === task.id)?.pr);
  const homeId = useClient(client, () => homeIdOf(client.conversations));
  const { label, detail } = useTaskText(useTaskListName(assistants, homeId));
  const line = detail(task);
  return (
    <div {...stylex.props(styles.glance)}>
      <div {...stylex.props(styles.head)}>
        <span {...stylex.props(styles.stands)}>{label(task)}</span>
        {pr && <PrMark number={pr.number} tone={pr.tone} />}
        <span {...stylex.props(styles.ago)}>{ago(task.doneAt ?? task.updatedAt)}</span>
      </div>
      {line && (
        <div dir="auto" {...stylex.props(styles.line)}>
          {line}
        </div>
      )}
    </div>
  );
}

const styles = stylex.create({
  card: { maxWidth: 320, paddingBlock: 10, paddingInline: 12, borderRadius: radii.lg },
  glance: { display: "grid", gap: 4 },
  head: { display: "flex", alignItems: "center", gap: 10 },
  stands: { fontWeight: 500, color: colors.strong },
  ago: { flexShrink: 0, marginInlineStart: "auto", fontSize: fontSize.small, lineHeight: lineHeight.small, color: colors.muted },
  line: { display: "-webkit-box", WebkitLineClamp: 3, WebkitBoxOrient: "vertical", overflow: "hidden", color: colors.muted },
});
