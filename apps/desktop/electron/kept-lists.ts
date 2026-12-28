// The lists of the last connection (conversations, projects, assistants, tasks), kept with the history cache, so the
// window opens on them while the server is still being reached, or away. The server's own replace them as they come.
import type { AssistantInfo, ConversationInfo, ProjectInfo, ServerMessage, SuggestionInfo, TaskCounts, TaskInfo } from "../../../src/protocol.ts";
import type { HistoryCache } from "./history-cache.ts";

export interface TaskBoard {
  readonly tasks: readonly TaskInfo[];
  readonly suggestions: readonly SuggestionInfo[];
  readonly taskCounts?: TaskCounts;
}

export interface Lists {
  readonly conversations: readonly ConversationInfo[];
  readonly projects: readonly ProjectInfo[];
  readonly assistants: readonly AssistantInfo[];
  readonly taskBoard: TaskBoard;
}

/** A task at work changes its row every few seconds; the file only has to be about right. */
const SAVE_EVERY_MS = 10_000;

export function createKeptLists(getHistoryCache: () => Pick<HistoryCache, "loadLists" | "saveLists">, current: () => Lists) {
  let timer: NodeJS.Timeout | undefined;
  const drop = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const save = () => {
    drop();
    try {
      getHistoryCache().saveLists(JSON.stringify(current()));
    } catch {}
  };
  return {
    /** What was kept for the device the cache is bound to. */
    restore(): Lists | undefined {
      try {
        const kept = getHistoryCache().loadLists();
        // Written by `save`; a cache of another protocol was cleared as it was bound.
        return kept === undefined ? undefined : (JSON.parse(kept) as Lists);
      } catch {
        return undefined;
      }
    },
    changed(): void {
      timer ??= setTimeout(save, SAVE_EVERY_MS);
      timer.unref();
    },
    /** Writes now what waits to be written. */
    flush(): void {
      if (timer) save();
    },
    /** The lists are gone (unpaired, another server): what waits must not be written over that. */
    drop,
  };
}

/** `lists` as the messages the server sends them in, for a window that is open already. */
export const listMessages = ({ conversations, projects, assistants, taskBoard }: Lists): ServerMessage[] => [
  { t: "projects", projects },
  { t: "assistants", assistants },
  { t: "tasks", ...taskBoard },
  { t: "conversations", conversations },
];
