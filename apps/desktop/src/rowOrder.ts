// The order of rows a person moves themselves: queued messages, and the assistants in the sidebar (`useReorder`).

/** Moves `id` so it sits at insertion slot `slot` (0..n, counted in the original list). */
export function moveRowId(ids: readonly string[], id: string, slot: number): string[] {
  const from = ids.indexOf(id);
  if (from === -1) return [...ids];
  const next = ids.filter((other) => other !== id);
  next.splice(slot > from ? slot - 1 : slot, 0, id);
  return next;
}

/** How far each of `rows` (from the top down, as they lie) is from where it would lie with row `from` moved to slot `slot`. */
export function rowShifts(rows: readonly { readonly top: number; readonly height: number }[], from: number, slot: number): number[] {
  const shifts = rows.map(() => 0);
  let top = rows[0]?.top ?? 0;
  moveRowId(
    rows.map((_, i) => String(i)),
    String(from),
    slot,
  ).forEach((id, place) => {
    const row = rows[Number(id)];
    const here = rows[place];
    const next = rows[place + 1];
    if (!row || !here) return;
    shifts[Number(id)] = top - row.top;
    // What lies between two places stays there: a gap, or a row that is not theirs to move.
    if (next) top += row.height + next.top - here.top - here.height;
  });
  return shifts;
}

/** `rows` as `ids` has them; those it does not have come last, as they were. */
export function inOrder<T extends { readonly id: string }>(rows: readonly T[], ids: readonly string[]): T[] {
  const rank = ({ id }: T) => (ids.includes(id) ? ids.indexOf(id) : ids.length);
  return [...rows].sort((a, b) => rank(a) - rank(b));
}

/** Gooko and the assistants where their person put them (`ConversationInfo.place`); as they are while none was moved. */
export function inPlace<T extends { readonly id: string; readonly place?: number }>(rows: readonly T[]): T[] {
  return rows.some((row) => row.place !== undefined) ? [...rows].sort((a, b) => (a.place ?? Infinity) - (b.place ?? Infinity)) : [...rows];
}
