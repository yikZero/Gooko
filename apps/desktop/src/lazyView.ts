// A view whose code is a file of its own, fetched ahead while the window has nothing to do. Not React's `lazy`: that
// shows its fallback once even for code already here, and then holds it for 300 ms, before the view may ask for its data.
import { type ComponentType, createElement, type ReactNode, useEffect, useState, useSyncExternalStore } from "react";

/** Not in the way of the first screen: its own requests and messages go first. */
const AHEAD_AFTER_MS = 1000;

const settled = Promise.withResolvers<void>();
let last: Promise<unknown> = settled.promise;

/** One at a time, each in a quiet moment. A view can bring more of them (settings has its pages). */
function fetchAhead(fetch: () => Promise<void>): void {
  last = last
    .then(() => new Promise((resolve) => requestIdleCallback(resolve)))
    .then(fetch)
    // Opening the view asks again, and says what went wrong.
    .catch(() => undefined);
}

/** Fetches the code of the views declared `lazyView`, once the window has settled. */
export function useViewsAhead(): void {
  useEffect(() => {
    const timer = setTimeout(settled.resolve, AHEAD_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
}

/** A view's code: there once `fetch` has it, whoever asked. */
export interface ViewCode<P> {
  readonly current: () => ComponentType<P> | undefined;
  readonly subscribe: (onHere: () => void) => () => void;
  readonly fetch: () => Promise<void>;
}

export function viewCode<P extends object>(load: () => Promise<ComponentType<P>>): ViewCode<P> {
  let View: ComponentType<P> | undefined;
  const waiting = new Set<() => void>();
  return {
    current: () => View,
    subscribe: (onHere) => {
      waiting.add(onHere);
      return () => waiting.delete(onHere);
    },
    fetch: async () => {
      View ??= await load();
      for (const onHere of waiting) onHere();
    },
  };
}

/** The view once its code is here; fetched as soon as it is `wanted`. */
export function useViewCode<P>(code: ViewCode<P>, wanted = true): ComponentType<P> | undefined {
  // Subscribed to, not only read: the code, fetched ahead, can arrive between this being drawn and its effect.
  const View = useSyncExternalStore(code.subscribe, code.current, code.current);
  const [failure, setFailure] = useState<unknown>();
  useEffect(() => {
    if (wanted && !code.current()) code.fetch().catch(setFailure);
  }, [code, wanted]);
  // To the error boundary, as `lazy` does.
  if (failure) throw failure;
  return View;
}

interface Fallback {
  readonly fallback?: ReactNode;
}

/**
 * The component `load` resolves to; `fallback` stands in while its code is not here yet. `{ ahead: false }` is for one
 * most windows never open: fetched only when it is.
 */
export function lazyView<P extends object>(load: () => Promise<ComponentType<P>>, { ahead = true } = {}): ComponentType<P & Fallback> {
  const code = viewCode(load);
  if (ahead) fetchAhead(code.fetch);
  return ({ fallback, ...props }) => createElement(LazyView<P>, { code, fallback, props: props as P });
}

function LazyView<P extends object>({ code, fallback, props }: { code: ViewCode<P>; props: P } & Fallback): ReactNode {
  const View = useViewCode(code);
  return View ? createElement(View, props) : fallback;
}
