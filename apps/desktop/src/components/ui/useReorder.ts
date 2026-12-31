import * as stylex from "@stylexjs/stylex";
import { type CSSProperties, type DragEvent, type KeyboardEvent, useCallback, useRef, useState } from "react";
import { moveRowId, rowShifts } from "@/rowOrder";
import { layout, motion } from "@/theme/tokens.stylex";

const ROW = "[data-reorder-row]";

/**
 * Rows a person puts in another order: dragged, or moved a place with ↑ and ↓. While one is dragged the others make room,
 * and it shows faintly where it would land. `list` goes on what they are dropped on, `row`, the styles of `look(id)` and
 * the `style` of `shift(id)` on each row, and `grip(id)` on what a row is dragged by, which may be the row itself.
 */
export function useReorder(ids: readonly string[], onReorder: (ids: string[]) => void) {
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropSlot, setDropSlot] = useState<number | null>(null);
  /** Where the rows lay when the drag began. */
  const [lay, setLay] = useState<readonly { top: number; height: number }[]>([]);
  const several = ids.length > 1;
  const endDrag = () => {
    setDragId(null);
    setDropSlot(null);
  };
  // The row being dragged is gone, or alone now: its grip is gone, and `dragend` with it.
  if (dragId !== null && !(several && ids.includes(dragId))) endDrag();

  const slotAt = ({ currentTarget, clientY }: DragEvent): number => {
    const rows = Array.from(currentTarget.querySelectorAll<HTMLElement>(ROW));
    const idx = rows.findIndex((row) => {
      const rect = row.getBoundingClientRect();
      // Where it lies without having made room: else the rows would move from under the pointer.
      const shifted = new DOMMatrix(getComputedStyle(row).transform).m42;
      return clientY < rect.top - shifted + rect.height / 2;
    });
    return idx === -1 ? rows.length : idx;
  };
  const hold = (e: DragEvent) => {
    if (!dragId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setDropSlot(slotAt(e));
  };
  const commit = (id: string, slot: number) => {
    const next = moveRowId(ids, id, slot);
    if (next.some((other, i) => other !== ids[i])) onReorder(next);
  };

  const shifts = dragId !== null && dropSlot !== null && lay.length === ids.length ? rowShifts(lay, ids.indexOf(dragId), dropSlot) : [];

  return {
    list: {
      // From the row it began on, whose own `onDragStart` came first.
      onDragStart: (e: DragEvent) => {
        const rows = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(ROW), (row) => row.getBoundingClientRect());
        setLay(rows.map(({ top, height }) => ({ top, height })));
      },
      // As one lets go, a row may just have come under the pointer: a `dragenter` not taken there would call the drop off.
      onDragEnter: hold,
      onDragOver: hold,
      // Held where it cannot be dropped, it would stay where it was.
      onDragLeave: (e: DragEvent) => {
        if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setDropSlot(null);
      },
      onDrop: (e: DragEvent) => {
        if (!dragId) return;
        e.preventDefault();
        commit(dragId, slotAt(e));
        endDrag();
      },
    },
    row: { "data-reorder-row": "" },
    // Only while one is dragged: let go, the rows are where they lie already.
    look: (id: string) => [dragId !== null && styles.making, dragId === id && styles.dragging] as const,
    shift: (id: string): CSSProperties | undefined => {
      const by = shifts[ids.indexOf(id)];
      return by ? { transform: `translateY(${by}px)` } : undefined;
    },
    grip: (id: string) => ({
      draggable: several,
      onDragStart: (e: DragEvent) => {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("application/x-gooko-row", id);
        // Held by a handle at its end, the whole row still comes along.
        const row = e.currentTarget.closest<HTMLElement>(ROW);
        if (row && row !== e.currentTarget) e.dataTransfer.setDragImage(row, row.offsetWidth - 16, row.offsetHeight / 2);
        setDragId(id);
      },
      onDragEnd: endDrag,
    }),
    /** ↑ and ↓ on the row `id`. */
    onArrow: (e: KeyboardEvent, id: string) => {
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
      e.preventDefault();
      const at = ids.indexOf(id);
      const slot = e.key === "ArrowUp" ? at - 1 : at + 2;
      if (slot >= 0 && slot <= ids.length) commit(id, slot);
    },
  };
}

/**
 * The order just asked for, shown from the moment a row is moved until the server's own has it: `save` settles by then,
 * and one that failed (which it says itself) leaves the server's.
 */
export function useOrderInFlight(save: (ids: string[]) => Promise<unknown>): [order: readonly string[] | null, reorder: (ids: string[]) => void] {
  const [order, setOrder] = useState<readonly string[] | null>(null);
  const last = useRef(0);
  const reorder = useCallback(
    (ids: string[]) => {
      const seq = ++last.current;
      setOrder(ids);
      void save(ids).finally(() => {
        if (last.current === seq) setOrder(null);
      });
    },
    [save],
  );
  return [order, reorder];
}

const styles = stylex.create({
  dragging: {
    opacity: 0.4,
  },
  // Making room for the one dragged.
  making: {
    transitionProperty: "transform",
    transitionDuration: motion.base,
    transitionTimingFunction: layout.ease,
  },
});
