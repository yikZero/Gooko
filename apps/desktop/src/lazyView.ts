// A view whose code is a file of its own, fetched ahead while the window has nothing to do. Not React's `lazy`: that
// shows its fallback once even for code already here, and then holds it for 300 ms, before the view may ask for its data.
import { type ComponentType, createElement, type ReactNode, useEffect, useState, useSyncExternalStore } from "react";

/** Not in the way of the first screen: its own requests and messages go first. */
const AHEAD_AFTER_MS = 1000;

const ahead: (() => Promise<unknown>)[] = [];
let settled = false;
let fetching = false;

async function fetchAhead(): Promise<void> {
  if (!settled || fetching) return;
  fetching = true;
  // One at a time, each in a quiet moment. A view can bring more of them (settings has its pages).
  for (let next = ahead.shift(); next; next = ahead.shift()) {
    await new Promise((resolve) => requestIdleCallback(resolve));
    // Opening the view asks again, and says what went wrong.
    await next().catch(() => undefined);
  }
  fetching = false;
}

/** Fetches the code of the views declared `lazyView`, once the window has settled. */
export function useViewsAhead(): void {
  useEffect(() => {
    const timer = setTimeout(() => {
      settled = true;
      void fetchAhead();
    }, AHEAD_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
}

interface Fallback {
  readonly fallback?: ReactNode;
}

/** A view's code: there once `fetch` has it, whoever asked. */
interface Code<P> {
  readonly current: () => ComponentType<P> | undefined;
  readonly subscribe: (onHere: () => void) => () => void;
  readonly fetch: () => Promise<void>;
}

/**
 * The component `load` resolves to; `fallback` stands in while its code is not here yet. `{ ahead: false }` is for one
 * most windows never open: fetched only when it is.
 */
export function lazyView<P extends object>(load: () => Promise<ComponentType<P>>, { ahead: early = true } = {}): ComponentType<P & Fallback> {
  let View: ComponentType<P> | undefined;
  const waiting = new Set<() => void>();
  const code: Code<P> = {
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
  if (early) ahead.push(code.fetch);
  void fetchAhead();
  return ({ fallback, ...props }) => createElement(LazyView<P>, { code, fallback, props: props as P });
}

function LazyView<P extends object>({ code, fallback, props }: { code: Code<P>; props: P } & Fallback): ReactNode {
  // Subscribed to, not only read: the code, fetched ahead, can arrive between this being drawn and its effect.
  const View = useSyncExternalStore(code.subscribe, code.current, code.current);
  const [failure, setFailure] = useState<unknown>();
  useEffect(() => {
    if (!code.current()) code.fetch().catch(setFailure);
  }, [code]);
  // To the error boundary, as `lazy` does.
  if (failure) throw failure;
  return View ? createElement(View, props) : fallback;
}
