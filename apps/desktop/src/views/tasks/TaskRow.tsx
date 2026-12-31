// A task row on the inbox page: its title, one muted line, at the end what it is filed under and its mark, and under
// the pointer two buttons (done and later, or what fits a task set aside or done) beside its "…" menu.
import * as stylex from "@stylexjs/stylex";
import { type ReactNode, useState } from "react";
import { Dot } from "@/components/ui/Dot";
import { FactPause } from "@/components/ui/Facts";
import { IconButton } from "@/components/ui/IconButton";
import { DropdownMenu, type MenuItem } from "@/components/ui/Menu";
import { Spinner } from "@/components/ui/Spinner";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconArrowCornerUpLeft, IconCheckmark1, IconClock, IconDotGrid1x3Horizontal, IconInbox } from "@/icons/central";
import { colors } from "@/theme/tokens.stylex";
import type { RowMark, TaskInfo } from "../../../../../src/protocol.ts";
import { useT } from "../../i18n.ts";
import { ParkMenu } from "./ParkMenu.tsx";
import { rowStyles } from "./taskRow.styles.ts";

export function TaskList({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul aria-label={label} {...stylex.props(rowStyles.list)}>
      {children}
    </ul>
  );
}

/**
 * The one mark of a row (`RowMark`), in the 16 px every list keeps for it: a dot when it asks for the person, a spinner
 * while it runs. The two dots differ in color alone, so `label` says it in words to a screen reader.
 * `flush`: at the end of its room, where text above it ends there too.
 */
export function RowMarkSlot({ mark, label, flush }: { mark: RowMark | undefined; label?: string; flush?: boolean }) {
  const said = mark && label ? { role: "img", "aria-label": label } : {};
  return (
    <span {...stylex.props(styles.mark, flush && styles.markFlush)} {...said}>
      {mark === "running" ? <Spinner size={12} /> : mark && <Dot tone={mark === "needs" ? "wait" : "new"} />}
    </span>
  );
}

export function TaskRow({
  task,
  second,
  until,
  who,
  moved,
  menu,
  onOpen,
  onDone,
  doneDisabled,
  doneTooltip,
  onPark,
  onUnpark,
  onReopen,
}: {
  task: TaskInfo;
  /** Concise muted line under the title. */
  second?: string;
  /** Until when it is set aside, or how long it has waited: across from that line. */
  until?: string;
  /** What it is filed under (a project, an assistant), in a column of its own. */
  who?: string;
  /** When it last moved ("4 min ago"). */
  moved?: string;
  menu: MenuItem[];
  onOpen: () => void;
  onDone?: () => void;
  doneDisabled?: boolean;
  doneTooltip?: string;
  /** "Later", where it is offered (`canPark`). */
  onPark?: (until: number, note: string | undefined) => void;
  /** Set aside: "Look now" takes the place of "Later". */
  onUnpark?: () => void;
  /** Done: opened again. */
  onReopen?: () => void;
}) {
  const t = useT();
  // Its menus are drawn outside the row: while one is open the row keeps its buttons and its highlight.
  const [menuOpen, setMenuOpen] = useState(false);
  const [parkOpen, setParkOpen] = useState(false);
  const held = menuOpen || parkOpen;
  const done = task.attention === "done";
  return (
    <li {...stylex.props(stylex.defaultMarker(), rowStyles.row)}>
      <button type="button" data-inbox-row="" onClick={onOpen} {...stylex.props(rowStyles.main, held && rowStyles.mainOn)}>
        <span {...stylex.props(rowStyles.text)}>
          <span dir="auto" {...stylex.props(rowStyles.title, done && rowStyles.titleDone)}>
            {task.title}
          </span>
          {second && (
            <span dir="auto" {...stylex.props(rowStyles.second)} data-full-text={second}>
              <FactPause />
              {second}
            </span>
          )}
        </span>
        <span {...stylex.props(rowStyles.end, held && rowStyles.endAway)}>
          {(who || moved) && (
            <span {...stylex.props(rowStyles.endLine)}>
              {who && (
                <span dir="auto" {...stylex.props(rowStyles.meta)} data-full-text={who}>
                  <FactPause />
                  {who}
                </span>
              )}
              {moved && (
                <span {...stylex.props(rowStyles.meta, rowStyles.moved)}>
                  <FactPause />
                  {moved}
                </span>
              )}
            </span>
          )}
          {(until || task.mark) && (
            <span {...stylex.props(rowStyles.endLine, rowStyles.endSecond)}>
              {until && (
                <span {...stylex.props(rowStyles.meta, rowStyles.until)} data-full-text={until}>
                  <FactPause />
                  {until}
                </span>
              )}
              {task.mark && <RowMarkSlot mark={task.mark} flush />}
            </span>
          )}
        </span>
      </button>
      <span {...stylex.props(rowStyles.actions, held && rowStyles.actionsOn)}>
        {done && onReopen && (
          <Tooltip content={t("tasks.reopen")} side="top">
            <IconButton icon={IconArrowCornerUpLeft} size="sm" label={t("tasks.reopen")} title="" onClick={onReopen} />
          </Tooltip>
        )}
        {!done && onDone && (
          <Tooltip content={doneTooltip ?? t("tasks.markDone")} side="top">
            <span {...stylex.props(styles.tipWrap)}>
              <IconButton icon={IconCheckmark1} size="sm" label={t("tasks.markDone")} title="" disabled={doneDisabled} onClick={onDone} />
            </span>
          </Tooltip>
        )}
        {!done && onUnpark && (
          <Tooltip content={t("tasks.unpark")} side="top">
            <IconButton icon={IconInbox} size="sm" label={t("tasks.unpark")} title="" onClick={onUnpark} />
          </Tooltip>
        )}
        {!done && onPark && (
          <ParkMenu
            title={task.title}
            onPark={onPark}
            onOpenChange={setParkOpen}
            trigger={({ open, triggerProps }) => (
              <Tooltip content={t("tasks.park.action")} side="top">
                <IconButton {...triggerProps} icon={IconClock} size="sm" label={t("tasks.park.action")} title="" pressed={open} />
              </Tooltip>
            )}
          />
        )}
        <DropdownMenu
          aria-label={t("tasks.menu", { title: task.title })}
          align="end"
          onOpenChange={setMenuOpen}
          items={menu}
          trigger={({ open, triggerProps }) => (
            <IconButton {...triggerProps} icon={IconDotGrid1x3Horizontal} size="sm" label={t("tasks.menu", { title: task.title })} title="" pressed={open} />
          )}
        />
      </span>
    </li>
  );
}

const styles = stylex.create({
  mark: { flexShrink: 0, display: "grid", placeItems: "center", width: 16, height: 16, color: colors.muted },
  markFlush: { justifyItems: "end" },
  tipWrap: { display: "inline-flex" },
});
