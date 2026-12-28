import { useEffect, useEffectEvent, useRef } from "react";

/**
 * Reads what depends on an answer, once for each `facts` (undefined: nothing to read yet) and each time it is seen again.
 * While the answer is `asking` it waits, if something is `shown` meanwhile: that answer may change the facts, and it
 * would be read twice. An answer that fails quietly changes nothing, so nothing is read; after one the person sees being
 * waited for (`loading`), it is.
 */
export function useReadAfter(
  facts: string | undefined,
  { asking, shown, loading }: { readonly asking: boolean; readonly shown: boolean; readonly loading: boolean },
  read: () => void,
): void {
  const readFor = useRef<string>(undefined);
  const onRead = useEffectEvent(read);
  // Hidden (React's <Activity>) or gone: read again when it is back.
  useEffect(
    () => () => {
      readFor.current = undefined;
    },
    [],
  );
  useEffect(() => {
    if (loading || facts === undefined) {
      readFor.current = undefined;
      return;
    }
    if ((asking && shown) || readFor.current === facts) return;
    readFor.current = facts;
    onRead();
  }, [facts, asking, shown, loading]);
}
