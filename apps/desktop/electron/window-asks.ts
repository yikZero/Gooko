// What the window is to show, asked for outside it: by a notification, a link, the Dock, or a conversation handed off
// from the iPhone. Each waits here until the window has it: there may be no window yet, or one still loading, which asks
// for all of it (`gooko:state`).
import type { NewTaskAsk, SafePairLink } from "../src/clientTypes.ts";
import type { IpcEventMap } from "./ipc-contract.ts";
import { whenLoaded } from "./own-page.ts";

interface Asks {
  /** A conversation to open. */
  select?: string;
  /** A pairing to confirm; nothing pairs before. */
  pairLink?: SafePairLink;
  /** A new task to write into its dialog. */
  newTask?: NewTaskAsk;
}

export function createWindowAsks(deps: {
  /** Brings the window forward; nothing when it made a new one. */
  reveal: () => Parameters<typeof whenLoaded>[0] | undefined;
  toRenderer: <K extends keyof IpcEventMap>(channel: K, ...payload: IpcEventMap[K]) => void;
}) {
  const asks: Asks = {};
  function ask<K extends keyof Asks>(kind: K, what: NonNullable<Asks[K]>, tell: (asked: NonNullable<Asks[K]>) => void): void {
    asks[kind] = what;
    const shown = deps.reveal();
    if (!shown) return;
    whenLoaded(shown, () => {
      const asked = asks[kind];
      if (asked) tell(asked);
    });
  }
  return {
    /** What the window has not taken yet. */
    waiting: (): Asks => ({ ...asks }),
    taken(kind: keyof Asks): void {
      delete asks[kind];
    },
    openConversation: (id: string): void => ask("select", id, (asked) => deps.toRenderer("gooko:select", asked)),
    openPairLink: (link: SafePairLink): void => ask("pairLink", link, (asked) => deps.toRenderer("gooko:pairLink", asked)),
    openNewTask: (task: NewTaskAsk): void => ask("newTask", task, (asked) => deps.toRenderer("gooko:newTask", asked)),
  };
}
