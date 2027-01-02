import { replaceEqualDeep } from "@tanstack/react-query";
import { useRef } from "react";

/**
 * A list the server sent whole, with the objects `had` for the rows that did not change, in whatever place they are now:
 * a memoised row is drawn again only for a change of its own. The list itself, too, when nothing in it changed.
 */
export function sameRows<T extends { readonly id: string }>(had: readonly T[], next: readonly T[]): readonly T[] {
  const byId = new Map(had.map((row) => [row.id, row]));
  const rows = next.map((row) => replaceEqualDeep(byId.get(row.id), row));
  return rows.length === had.length && rows.every((row, i) => row === had[i]) ? had : rows;
}

/** A map made again, by the same rule: the values `had` under the keys whose values did not change. */
export function sameValues<V>(had: ReadonlyMap<string, V>, next: ReadonlyMap<string, V>): ReadonlyMap<string, V> {
  const values = new Map([...next].map(([key, value]) => [key, replaceEqualDeep(had.get(key), value)]));
  return values.size === had.size && [...values].every(([key, value]) => had.has(key) && value === had.get(key)) ? had : values;
}

/** The value made in this render, or the one of the render before while `same` finds nothing changed between them. */
export function useSame<T>(next: T, same: (had: T, next: T) => T = replaceEqualDeep): T {
  const had = useRef(next);
  had.current = same(had.current, next);
  return had.current;
}
