// What the window is to show, asked for outside it: by a notification, a link, the Dock, or a conversation handed off
// from the iPhone. Each waits here until there is a server to show it from, and until the window has it: there may be no
// window yet, or one still loading, which asks for all of it (`gooko:state`).
import type { NewTaskAsk, SafePairLink } from "../src/clientTypes.ts";
import type { IpcEventMap } from "./ipc-contract.ts";
import { type IpcRegistrar, onIpc, type Trusted } from "./ipc-main.ts";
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
  function tell({ select, pairLink, newTask }: Asks): void {
    if (select !== undefined) deps.toRenderer("gooko:select", select);
    if (pairLink) deps.toRenderer("gooko:pairLink", pairLink);
    if (newTask) deps.toRenderer("gooko:newTask", newTask);
  }
  /** The page that will be told, once it has loaded, of all it has not taken by then. */
  let loading: object | undefined;
  function ask(what: Asks): void {
    Object.assign(asks, what);
    const shown = deps.reveal();
    if (!shown) return;
    const page = shown.webContents;
    if (!page.isLoading()) tell(what);
    else if (loading !== page) {
      loading = page;
      whenLoaded(shown, () => {
        loading = undefined;
        tell(asks);
      });
    }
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
  const taken = (kind: keyof Asks): void => {
    delete asks[kind];
  };
  return {
    /** Once there is a server. */
    openAsked(): void {
      const open = held;
      held = undefined;
      open?.();
    },
    /** What the window has not taken yet. */
    waiting: (): Asks => ({ ...asks }),
    taken,
    /** The window says what it has taken. */
    registerIpc: (ipcMain: IpcRegistrar, trusted: Trusted) =>
      onIpc(ipcMain, {
        "gooko:consumePairLink": (event) => {
          if (trusted(event)) taken("pairLink");
        },
        "gooko:selected": (event, id) => {
          if (trusted(event) && id === asks.select) taken("select");
        },
        "gooko:newTaskTaken": (event) => {
          if (trusted(event)) taken("newTask");
        },
      }),
    openConversation: (id: string): void => whenPaired(() => ask({ select: id })),
    openPairLink: (link: SafePairLink): void => ask({ pairLink: link }),
    openNewTask: (task: NewTaskAsk): void => whenPaired(() => ask({ newTask: task })),
  };
}
