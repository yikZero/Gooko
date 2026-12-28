// What the window is to show, asked for outside it: by a notification, a link, the Dock, or a conversation handed off
// from the iPhone. Each waits here until there is a server to show it from, and until the window has it: there may be no
// window yet, or one still loading, which asks for all of it (`gooko:state`).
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
  paired: () => boolean;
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
  /** Asked for last while there was no server: the app is still starting, or not paired. */
  let held: (() => void) | undefined;
  /** Connecting to a server starts over what the window is to show, so it is asked only then. */
  function whenPaired(open: () => void): void {
    if (deps.paired()) open();
    else {
      held = open;
      deps.reveal();
    }
  }
  return {
    /** Once there is a server. */
    openAsked(): void {
      const open = held;
      held = undefined;
      open?.();
    },
    /** What the window has not taken yet. */
    waiting: (): Asks => ({ ...asks }),
    taken(kind: keyof Asks): void {
      delete asks[kind];
    },
    openConversation: (id: string): void => whenPaired(() => ask("select", id, (asked) => deps.toRenderer("gooko:select", asked))),
    openPairLink: (link: SafePairLink): void => ask("pairLink", link, (asked) => deps.toRenderer("gooko:pairLink", asked)),
    openNewTask: (task: NewTaskAsk): void => whenPaired(() => ask("newTask", task, (asked) => deps.toRenderer("gooko:newTask", asked))),
  };
}
