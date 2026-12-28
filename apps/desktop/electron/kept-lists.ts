// The lists of the last connection (conversations, projects, assistants, tasks), kept with the history cache, so the
// window opens on them while the server is still being reached, or away. The server's own replace them as they come.
import type { AssistantInfo, ConversationInfo, ProjectInfo, ServerMessage, SuggestionInfo, TaskCounts, TaskInfo } from "../../../src/protocol.ts";
import { withChanged } from "../../../src/shared/changed-rows.ts";
import type { HistoryCache } from "./history-cache.ts";

interface TaskBoard {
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

export const NO_LISTS: Lists = { conversations: [], projects: [], assistants: [], taskBoard: { tasks: [], suggestions: [] } };

/** `lists` with what `message` brings of them; the same object when it brings nothing. */
export function withListMessage(lists: Lists, message: ServerMessage): Lists {
  switch (message.t) {
    case "welcome":
      return {
        conversations: message.conversations,
        projects: message.projects ?? [],
        assistants: message.assistants ?? [],
        taskBoard: taskBoardOf(message),
      };
    case "conversations":
      return { ...lists, conversations: message.conversations };
    case "conversations_changed":
      return { ...lists, conversations: withChanged(lists.conversations, message.conversations) };
    case "projects":
      return { ...lists, projects: message.projects ?? [] };
    case "assistants":
      return { ...lists, assistants: message.assistants ?? [] };
    case "tasks":
      return { ...lists, taskBoard: taskBoardOf(message) };
    default:
      return lists;
  }
}

const taskBoardOf = ({ tasks = [], suggestions = [], taskCounts }: Partial<TaskBoard>): TaskBoard => ({ tasks, suggestions, taskCounts });

/** `lists` as the messages the server sends them in, for a window that is open already. */
export const listMessages = ({ conversations, projects, assistants, taskBoard }: Lists): ServerMessage[] => [
  { t: "projects", projects },
  { t: "assistants", assistants },
  { t: "tasks", ...taskBoard },
  { t: "conversations", conversations },
];

/** A task at work changes its row every few seconds, and each time all lists are written: the file only has to be about right. */
const SAVE_EVERY_MS = 60_000;

/** Whether they can be shown at all. Their rows are as this protocol has them: a cache of another was cleared as it was bound. */
const isLists = (kept: Partial<Lists> | null): kept is Lists =>
  [kept?.conversations, kept?.projects, kept?.assistants, kept?.taskBoard?.tasks, kept?.taskBoard?.suggestions].every(Array.isArray);

export function createKeptLists(getHistoryCache: () => Pick<HistoryCache, "loadLists" | "saveLists">, current: () => Lists) {
  let timer: NodeJS.Timeout | undefined;
  const drop = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const save = () => {
    drop();
    try {
      const lists = current();
      // Environment variables may hold a secret, and the file is not encrypted; the settings page asks for them itself.
      const projects = lists.projects.map((project) => ({ ...project, env: {} }));
      getHistoryCache().saveLists(JSON.stringify({ ...lists, projects }));
    } catch {}
  };
  return {
    /** What was kept for the device the cache is bound to. */
    restore(): Lists | undefined {
      try {
        const kept: Partial<Lists> | null = JSON.parse(getHistoryCache().loadLists() ?? "null");
        return isLists(kept) ? kept : undefined;
      } catch {
        return undefined;
      }
    },
    changed(): void {
      timer ??= setTimeout(save, SAVE_EVERY_MS).unref();
    },
    /** Writes now what waits to be written. */
    flush(): void {
      if (timer) save();
    },
    /** The lists are gone (unpaired, another server): what waits must not be written over that. */
    drop,
  };
}
