// A view whose code is a file of its own, fetched ahead while the window has nothing to do. Not React's `lazy`: that
// shows its fallback once even for code already here, and then holds it for 300 ms, before the view may ask for its data.
import { type ComponentType, type ReactNode, useEffect, useState } from "react";

/** Not in the way of the first screen: its own requests and messages go first. */
const AHEAD_AFTER_MS = 1000;

interface Fallback {
  readonly fallback?: ReactNode;
}

interface Code<P> {
  View?: ComponentType<P>;
  readonly fetch: () => Promise<void>;
}

const ahead: (() => Promise<unknown>)[] = [];
let fetching = false;

async function fetchAhead(): Promise<void> {
  if (fetching) return;
  fetching = true;
  // One at a time, each in a quiet moment. A view can bring more of them (settings has its pages).
  for (let next = ahead.shift(); next; next = ahead.shift()) {
    await new Promise((resolve) => requestIdleCallback(resolve));
    // Opening the view asks again, and says what went wrong.
    await next().catch(() => undefined);
  }
  fetching = false;
}

/** Fetches the code of every view declared `lazyView`, once the window has settled. */
export function useViewsAhead(): void {
  useEffect(() => {
    const timer = setTimeout(() => void fetchAhead(), AHEAD_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
}

/** The component `load` resolves to; `fallback` stands in while its code is not here yet. */
export function lazyView<P extends object>(load: () => Promise<ComponentType<P>>): ComponentType<P & Fallback> {
  const code: Code<P> = {
    fetch: async () => {
      code.View ??= await load();
    },
  };
  ahead.push(code.fetch);
  return (props) => <LazyView code={code} props={props} />;
}

function LazyView<P extends object>({ code, props }: { code: Code<P>; props: P & Fallback }) {
  const [, setReady] = useState(false);
  const [failure, setFailure] = useState<unknown>();
  useEffect(() => {
    if (!code.View) code.fetch().then(() => setReady(true), setFailure);
  }, [code]);
  // To the error boundary, as `lazy` does.
  if (failure) throw failure;
  return code.View ? <code.View {...props} /> : props.fallback;
}
