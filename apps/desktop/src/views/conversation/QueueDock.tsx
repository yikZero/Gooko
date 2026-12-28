// Queue shelf inside the composer's gray shell: one quiet row per queued follow-up (one line of text, its file,
// and on hover edit / delete / send now / drag), then the ones still on their way to the agent (nothing to edit yet).
// One message alone has no title over it.

import * as stylex from "@stylexjs/stylex";
import { type DragEvent, type KeyboardEvent, memo, type ReactNode, useRef, useState } from "react";
import { IconButton } from "@/components/ui/IconButton";
import { Spinner } from "@/components/ui/Spinner";
import { IconArrowCornerUpLeft, IconCrossMedium, IconDotGrid2x3, IconPencil, IconTextQuote, IconTrashCan } from "@/icons/central";
import type { QueuedMessage } from "../../client.ts";
import { FileMark } from "../../components/LinkBrandIcon.tsx";
import { SenderAvatar } from "../../components/SenderAvatar.tsx";
import { type Translate, useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { moveQueueId } from "../../queueOrder.ts";
import { rowHoverMarker } from "../../theme/markers.stylex.ts";
import { composerStyles } from "../Composer.styles.ts";
import { queueDockStyles as styles } from "./QueueDock.styles.ts";
import { triggerWords } from "./triggerWords.ts";

const DRAG_TYPE = "application/x-gooko-queue";

export interface QueueDockProps {
  /** Queued follow-ups in display order. */
  queue: readonly QueuedMessage[];
  /** Follow-ups the host holds that the agent does not have yet, with what they wait for. */
  waiting?: readonly QueuedMessage[];
  waitingLabel?: string;
  editingId?: string;
  busyItemId?: string | null;
  onSteerNow: (item: QueuedMessage) => void;
  onEdit: (item: QueuedMessage) => void;
  onDelete: (item: QueuedMessage) => void;
  onReorder: (itemIds: string[]) => void;
  onClearAll?: () => void;
}

/** What a queued message brings besides its words: its first file, or the passage it replies to. */
function Brings({ mark, title, more = 0, children }: { mark: ReactNode; title?: string; more?: number; children: ReactNode }) {
  return (
    <span {...stylex.props(styles.brings)} title={title}>
      {mark}
      <span {...stylex.props(styles.bringsName)}>{children}</span>
      {more > 0 && <span>+{more}</span>}
    </span>
  );
}

/** The words of a queued message, or what stands for them when it has none. */
function queuedWords(item: QueuedMessage, t: Translate): string {
  if (item.trigger) return triggerWords([item.trigger.line], t);
  const files = item.files?.length ?? 0;
  return item.text || (files > 0 ? t("queue.attachments", { count: files }) : t("queue.emptyText"));
}

/** Its first file, when its words do not already stand for the files. */
function BringsFile({ item }: { item: QueuedMessage }) {
  const first = item.files?.[0];
  if (!first || !item.text || item.trigger) return null;
  const count = item.files?.length ?? 0;
  return (
    <Brings
      mark={<FileMark name={first.name} mediaType={first.mediaType} size={16} />}
      title={count > 1 ? item.files?.map((file) => file.name).join("\n") : undefined}
      more={count - 1}
    >
      {first.name}
    </Brings>
  );
}

/** A message the person cannot change here: one from an assistant or the system, or one still on its way (`status`). */
function FixedRow({ item, status }: { item: QueuedMessage; status?: string }) {
  const t = useT();
  return (
    <div {...stylex.props(composerStyles.shelfRow, styles.row)}>
      {item.sender?.kind === "assistant" && <SenderAvatar sender={item.sender} size={20} />}
      <span {...stylex.props(styles.text, styles.textQuiet)}>{queuedWords(item, t)}</span>
      <BringsFile item={item} />
      {status && (
        <span {...stylex.props(styles.status)} role="status">
          <Spinner size={12} />
          {status}
        </span>
      )}
    </div>
  );
}

export const QueueDock = memo(function QueueDock({
  queue,
  waiting = [],
  waitingLabel,
  editingId,
  busyItemId,
  onSteerNow,
  onEdit,
  onDelete,
  onReorder,
  onClearAll,
}: QueueDockProps) {
  const t = useT();
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropSlot, setDropSlot] = useState<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const count = queue.length + waiting.length;
  if (count === 0) return null;

  // Only items without a sender tag belong to the person: drag-reorder, edit, delete, steer-now, and clear-all apply only to them.
  const ownItems = queue.filter((item) => !item.sender);
  const ids = ownItems.map((item) => item.id);
  const several = ownItems.length > 1;
  const endDrag = () => {
    setDragId(null);
    setDropSlot(null);
  };
  // The message being dragged was sent, or is alone now: its handle is gone, and `dragend` with it.
  if (dragId !== null && !(several && ids.includes(dragId))) endDrag();

  const slotAt = (clientY: number): number => {
    const rows = Array.from(listRef.current?.querySelectorAll<HTMLElement>("[data-queue-row]") ?? []);
    const idx = rows.findIndex((row) => {
      const rect = row.getBoundingClientRect();
      return clientY < rect.top + rect.height / 2;
    });
    return idx === -1 ? rows.length : idx;
  };
  const commit = (id: string, slot: number) => {
    const next = moveQueueId(ids, id, slot);
    if (next.some((other, i) => other !== ids[i])) onReorder(next);
  };
  const onListDragOver = (e: DragEvent) => {
    if (!dragId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setDropSlot(slotAt(e.clientY));
  };
  const onListDrop = (e: DragEvent) => {
    if (!dragId) return;
    e.preventDefault();
    commit(dragId, slotAt(e.clientY));
    endDrag();
  };
  const onHandleKey = (e: KeyboardEvent, ownIdx: number) => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    const slot = e.key === "ArrowUp" ? ownIdx - 1 : ownIdx + 2;
    if (slot >= 0 && slot <= ids.length) commit(ids[ownIdx]!, slot);
  };

  let ownCursor = 0;

  return (
    <section aria-label={t("queue.regionLabel")}>
      {(editingId || count > 1) && (
        <div {...stylex.props(composerStyles.shelfRow, !editingId && styles.headerOverRows)}>
          <span {...stylex.props(styles.headerTitle)}>{editingId ? t("queue.editingTitle") : t("queue.title", { count })}</span>
          {onClearAll && !editingId && several && (
            <IconButton size="sm" iconSize={14} icon={IconCrossMedium} label={t("queue.clearAll")} disabled={Boolean(busyItemId)} onClick={onClearAll} />
          )}
        </div>
      )}
      {/* While one message is edited the shelf is just its title: the message itself is in the input card below. */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: drop target for reordering; rows also reorder with arrow keys on the handle */}
      <div ref={listRef} {...stylex.props(styles.list, Boolean(editingId) && styles.listHidden)} onDragOver={onListDragOver} onDrop={onListDrop}>
        {queue.map((item) => {
          if (item.sender) return <FixedRow key={item.id} item={item} />;
          const isBusy = busyItemId === item.id || busyItemId === "__all__";
          const ownIdx = ownCursor++;
          return (
            <div
              key={item.id}
              data-queue-row=""
              {...stylex.props(
                rowHoverMarker,
                composerStyles.shelfRow,
                styles.row,
                styles.rowOwn,
                dragId === item.id && styles.rowDragging,
                dropSlot === ownIdx && styles.dropBefore,
                dropSlot === ownItems.length && ownIdx === ownItems.length - 1 && styles.dropAfter,
              )}
            >
              <button type="button" {...stylex.props(styles.textBtn)} disabled={isBusy} onClick={() => onEdit(item)}>
                <span {...stylex.props(styles.text, !item.text && styles.textQuiet)}>{queuedWords(item, t)}</span>
              </button>
              {item.quote && <Brings mark={<Icon icon={IconTextQuote} />}>{item.quote.text}</Brings>}
              <BringsFile item={item} />
              <div {...stylex.props(styles.actions)}>
                <IconButton size="sm" iconSize={14} icon={IconPencil} label={t("queue.edit")} disabled={isBusy} onClick={() => onEdit(item)} />
                <IconButton
                  size="sm"
                  iconSize={14}
                  icon={IconTrashCan}
                  label={t("queue.delete")}
                  xstyle={styles.delete}
                  disabled={isBusy}
                  onClick={() => onDelete(item)}
                />
                <IconButton
                  size="sm"
                  iconSize={14}
                  icon={IconArrowCornerUpLeft}
                  label={t("queue.steerNow")}
                  disabled={isBusy}
                  onClick={() => onSteerNow(item)}
                />
                {several && (
                  <IconButton
                    size="sm"
                    iconSize={14}
                    icon={IconDotGrid2x3}
                    label={t("queue.dragHandle")}
                    xstyle={styles.handle}
                    disabled={Boolean(busyItemId)}
                    draggable={!busyItemId}
                    onKeyDown={(e) => onHandleKey(e, ownIdx)}
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = "move";
                      e.dataTransfer.setData(DRAG_TYPE, item.id);
                      const row = e.currentTarget.closest<HTMLElement>("[data-queue-row]");
                      if (row) e.dataTransfer.setDragImage(row, row.offsetWidth - 16, row.offsetHeight / 2);
                      setDragId(item.id);
                    }}
                    onDragEnd={endDrag}
                  />
                )}
              </div>
            </div>
          );
        })}
        {waiting.map((item) => (
          <FixedRow key={item.id} item={item} status={waitingLabel} />
        ))}
      </div>
    </section>
  );
});
