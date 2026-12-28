// The menu of the Dock icon: the conversations something happened in last, and a new task. For when the window is closed
// or behind others: one click is at the conversation, where the icon itself only brings back what was on screen.
import type { App, Menu, MenuItemConstructorOptions } from "electron";
import type { ConversationInfo } from "../../../src/protocol.ts";
import { cut } from "../../../src/shared/message-format.ts";
import { sayIn } from "./main-text.ts";

const SHOWN = 5;
const TITLE_MAX = 40;

/** What the menu lists, newest first: assistants and tasks, not the runs of a schedule. */
export const dockConversations = (conversations: readonly ConversationInfo[]): readonly { readonly id: string; readonly title: string }[] =>
  conversations
    .filter((c) => c.kind !== "run" && c.title)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, SHOWN)
    .map(({ id, title }) => ({ id, title: cut(title, TITLE_MAX) }));

export interface DockMenuDeps {
  /** `dock`: macOS only. */
  app: Pick<App, "dock" | "isReady">;
  Menu: Pick<typeof Menu, "buildFromTemplate">;
  language: () => string;
  paired: () => boolean;
  conversations: () => readonly ConversationInfo[];
  openConversation: (id: string) => void;
  openNewTask: () => void;
}

/** `sync` after the lists, the language or the pairing changed: it sets the menu only when it would read differently. */
export function createDockMenu(deps: DockMenuDeps): { sync(): void } {
  let shown = "";
  return {
    sync() {
      const { dock } = deps.app;
      if (!dock || !deps.app.isReady()) return;
      const rows = deps.paired() ? dockConversations(deps.conversations()) : [];
      const language = deps.language();
      const now = JSON.stringify([deps.paired(), language, rows]);
      if (now === shown) return;
      shown = now;
      const template: MenuItemConstructorOptions[] = [
        // A lone & would be taken for the mark of a shortcut.
        ...rows.map(({ id, title }) => ({ label: title.replaceAll("&", "&&"), click: () => deps.openConversation(id) })),
        ...(rows.length ? [{ type: "separator" } as const] : []),
        ...(deps.paired() ? [{ label: sayIn(language, "menuNewTask"), click: () => deps.openNewTask() }] : []),
      ];
      dock.setMenu(deps.Menu.buildFromTemplate(template));
    },
  };
}
