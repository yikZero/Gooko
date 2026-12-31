// A routine's result posted into the conversation it delivers to: a report, not the assistant speaking – read in full
// where it landed, its heading opening the run.

import * as stylex from "@stylexjs/stylex";
import { memo } from "react";
import { Facts } from "@/components/ui/Facts";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconArrowUpRight } from "@/icons/central";
import { colors, fontSize, lineHeight } from "@/theme/tokens.stylex";
import type { GookoClient } from "../../client.ts";
import { useClock } from "../../clock.ts";
import { Markdown } from "../../components/Markdown.tsx";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { conversationStyles } from "./conversation.styles.ts";

export const RoutineResultItem = memo(function RoutineResultItem({
  client,
  id,
  name,
  conversationId,
  body,
  timestamp,
  highlighted,
  onOpenRun,
}: {
  client: GookoClient;
  id: string;
  name?: string;
  conversationId?: string;
  body: string;
  timestamp?: number;
  highlighted?: boolean;
  onOpenRun?: (conversationId: string) => void;
}) {
  const t = useT();
  const clock = useClock();
  const time = timestamp !== undefined && Number.isFinite(timestamp) ? clock.time(timestamp) : undefined;
  const title = <Facts of={[name || t("routines.resultFrom"), time]} />;
  return (
    <div {...stylex.props(styles.item, highlighted && conversationStyles.msgJumpHighlight)} data-item-id={id}>
      {conversationId && onOpenRun ? (
        <Tooltip content={t("routines.openRun")}>
          <button type="button" data-selectable="" {...stylex.props(styles.title, styles.titleLink)} onClick={() => onOpenRun(conversationId)}>
            <span>{title}</span>
            <Icon icon={IconArrowUpRight} size={12} />
          </button>
        </Tooltip>
      ) : (
        <span {...stylex.props(styles.title)}>
          <span>{title}</span>
        </span>
      )}
      <Markdown client={client}>{body}</Markdown>
    </div>
  );
});

const styles = stylex.create({
  item: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    width: "100%",
    minWidth: 0,
    paddingLeft: 12,
    borderLeftWidth: 2,
    borderLeftStyle: "solid",
    borderLeftColor: colors.line,
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
  },
  title: {
    alignSelf: "flex-start",
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    maxWidth: "100%",
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    color: colors.muted,
  },
  titleLink: {
    color: {
      default: colors.muted,
      ":hover": colors.ink,
    },
  },
});
