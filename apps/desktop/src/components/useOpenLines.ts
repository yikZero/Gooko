// The lines of a turn a person opened where they stand, remembered with the conversation like all it has open.
import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import { useConversationExpandStore } from "../views/conversation/expandState.tsx";

export interface OpenLines {
  readonly has: (id: string) => boolean;
  readonly open: (id: string) => void;
  readonly close: (ids: readonly string[]) => void;
}

const NONE: ReadonlySet<string> = new Set();

/** `ids`: what the lines there are go by. */
export function useOpenLines(scopeKey: string | undefined, ids: readonly string[]): OpenLines {
  const store = useConversationExpandStore();
  const kept = scopeKey === undefined ? undefined : (store ?? undefined);
  const keyOf = useCallback((id: string) => `${scopeKey}:line:${id}`, [scopeKey]);
  // Nothing to remember them in: as long as the turn is drawn.
  const [local, setLocal] = useState(NONE);
  const subscribe = useCallback((listener: () => void) => kept?.subscribe(listener) ?? (() => {}), [kept]);
  const read = () => (kept ? JSON.stringify(ids.filter((id) => kept.get(keyOf(id)))) : "");
  const snapshot = useSyncExternalStore(subscribe, read, read);
  const opened = useMemo<ReadonlySet<string>>(() => (kept ? new Set(JSON.parse(snapshot || "[]")) : local), [kept, snapshot, local]);
  return useMemo(() => {
    const set = (changed: readonly string[], open: boolean) => {
      if (kept) for (const id of changed) kept.set(keyOf(id), open);
      else setLocal((prev) => new Set(open ? [...prev, ...changed] : [...prev].filter((id) => !changed.includes(id))));
    };
    return { has: (id) => opened.has(id), open: (id) => set([id], true), close: (closed) => set(closed, false) };
  }, [kept, keyOf, opened]);
}
