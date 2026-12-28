import { replaceEqualDeep } from "@tanstack/react-query";

/**
 * A list the server sent whole, with the objects `had` for the rows that did not change, in whatever place they are now:
 * a memoised row is drawn again only for a change of its own. The list itself, too, when nothing in it changed.
 */
export function sameRows<T extends { readonly id: string }>(had: readonly T[], next: readonly T[]): readonly T[] {
  const byId = new Map(had.map((row) => [row.id, row]));
  const rows = next.map((row) => replaceEqualDeep(byId.get(row.id), row));
  return rows.length === had.length && rows.every((row, i) => row === had[i]) ? had : rows;
}
