// A task named in a reply (`gooko://tasks/<id>`): its title as it is now and whether it is finished, opening its conversation.
import * as stylex from "@stylexjs/stylex";
import type { KeyboardEvent, ReactNode } from "react";
import type { GookoClient } from "../client.ts";
import { useClient } from "../clientHooks.ts";
import { useT } from "../i18n.ts";
import { InlineMark, InlineTaskMark } from "./LinkBrandIcon.tsx";
import { useMentions } from "./MentionChip.tsx";
import { mediaStyles } from "./media.styles.ts";

/**
 * `words` are the link's own. A task that is not among the ones the client has was finished a while ago if the server
 * `checked` the text (src/tasks/links.ts), and may be anyone's or none if not: then only the words stay.
 */
export function TaskLink({ client, id, checked, gap, words }: { client: GookoClient; id: string; checked: boolean; gap: ReactNode; words: ReactNode }) {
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
  return (
    <>
      {gap}
      {/* biome-ignore lint/a11y/useSemanticElements: it opens a page of the app, there is no address for an anchor */}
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
    </>
  );
}
