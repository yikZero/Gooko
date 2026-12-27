// What the panel beside an assistant's conversation shows and changes: its name, look and personality, and what it
// remembers. What it runs on is chosen in the conversation (`keepAssistantModel`). A person's own Gooko and their other assistants are kept in different places; the apps ask here for
// either by its conversation and need not know.

import { readFileSync, statSync } from "node:fs";
import { basename, join, relative, sep } from "node:path";
import { assistantSlugFromId, memoryFiles, readAssistant, type SaveAssistantInput, saveAssistant } from "../assistant.ts";
import { withTint } from "../avatar-hue.ts";
import { resolveAvatarInput } from "../avatar-store.ts";
import { clientError, invalidParams } from "../client-errors.ts";
import type { ConversationHost } from "../conversations.ts";
import type { GookoHome } from "../home.ts";
import { chunkMarkdown } from "../memory/search-index.ts";
import type { AssistantInfo, AssistantMemory, AssistantMemoryFile, AssistantProfile, MemoryNote } from "../protocol.ts";
import { assistantUses, loadPersonSettings, savePersonSettings, usableModel } from "../settings.ts";
import { noteBlocks, notesPath, sourceSeqs, withoutSourceMarks } from "../shared/memory-notes.ts";
import type { ConversationRow, Store } from "../store.ts";
import type { RawParams } from "./answers.ts";
import { identitySaved } from "./dialog-access.ts";
import { readIdentity, readSoul, saveIdentityFrom } from "./identity.ts";

interface ProfileContext {
  readonly home: GookoHome;
  readonly store: Store;
  readonly host: Pick<ConversationHost, "listChanged" | "recycle">;
  readonly saveAssistant: (input: SaveAssistantInput) => Promise<AssistantInfo>;
}

/** The most notes sent, the newest. */
const NOTES_SHOWN = 50;

/** The long-term conversation `id`, a person's own Gooko or one of their assistants. */
function longTermRow(store: Store, id: string): ConversationRow {
  const row = store.conversation(id);
  if (!row || (row.kind !== "main" && row.kind !== "assistant")) throw clientError("This conversation has no assistant of its own", "这个对话没有对应的助手");
  return row;
}

function specialistOf(home: GookoHome, row: ConversationRow): AssistantInfo {
  const found = readAssistant(home, row.userId, assistantSlugFromId(row.id) ?? "");
  if (!found) throw clientError("This assistant was deleted", "这个助手已被删除", "not_found");
  return found;
}

export function assistantProfile({ home, store }: Pick<ProfileContext, "home" | "store">, conversation: string): AssistantProfile {
  const row = longTermRow(store, conversation);
  if (row.kind === "main") return { conversationId: row.id, ...readIdentity(home, row.userId), soul: readSoul(home, row.userId) };
  const { id, name, description, soul, avatar, color, tint } = withTint(home, specialistOf(home, row));
  return {
    conversationId: row.id,
    assistant: id,
    name,
    description,
    soul,
    ...(avatar ? { avatar } : {}),
    ...(color ? { color } : {}),
    ...(tint ? { tint } : {}),
  };
}

/** Saves the fields given, leaves the others as they are, and answers with the whole. */
export async function saveAssistantProfile(ctx: ProfileContext, conversation: string, params: RawParams<"assistants.profile.save">): Promise<AssistantProfile> {
  const { home, store } = ctx;
  const row = longTermRow(store, conversation);
  const text = (key: "name" | "description" | "soul" | "soulBefore" | "color") => {
    const value = params[key];
    if (value !== undefined && typeof value !== "string") throw invalidParams(`${key} must be a string`);
    return value;
  };
  const [name, soul, soulBefore] = [text("name"), text("soul"), text("soulBefore")];
  // The whole file is replaced: not over what the assistant, a rename or another device wrote meanwhile.
  if (soul !== undefined && soulBefore !== undefined && soulBefore.trim() !== assistantProfile(ctx, conversation).soul.trim()) {
    throw clientError(
      "The personality changed while you were editing. Copy your text, cancel, and edit it again.",
      "编辑期间性格有了新的改动。先复制你写的内容，取消后再重新编辑。",
      "conflict",
    );
  }
  if (row.kind === "main") {
    if (name !== undefined || soul !== undefined || params.avatar !== undefined) {
      identitySaved(store, ctx.host, row.userId, await saveIdentityFrom(home, store, row.userId, { name, soul, avatar: params.avatar }));
    }
  } else {
    const current = specialistOf(home, row);
    await ctx.saveAssistant({
      id: current.id,
      name: name ?? current.name,
      description: text("description"),
      soul,
      avatar: await resolveAvatarInput(home, store, row.userId, params.avatar, "assistant", { allowHostPath: false }),
      color: params.color === null ? null : text("color"),
      userId: row.userId,
    });
  }
  return assistantProfile(ctx, conversation);
}

/**
 * Keeps what was chosen in an assistant's conversation as the assistant's own, so that a restart or a change to its
 * profile does not undo it. `model` "": it follows its person's default again, and so does its thinking unless a level
 * is given; the level it would use anyway is not kept either.
 */
export function keepAssistantModel({ home, store }: Pick<ProfileContext, "home" | "store">, conversation: string, model: string, thinking?: string): void {
  const row = longTermRow(store, conversation);
  const { userId } = row;
  let level = thinking ?? (model ? undefined : "");
  if (level === assistantUses(home, userId).thinking) level = "";
  if (row.kind === "assistant") {
    const { id, name } = specialistOf(home, row);
    saveAssistant(home, { userId, id, name, model, ...(level === undefined ? {} : { thinking: level }) });
    return;
  }
  const { mainModel: _, mainThinkingLevel, ...others } = loadPersonSettings(home, userId).defaults;
  const kept = level ?? mainThinkingLevel;
  savePersonSettings(home, userId, { defaults: { ...others, ...(model ? { mainModel: model } : {}), ...(kept ? { mainThinkingLevel: kept } : {}) } });
}

/** Whether a long-term conversation runs on a model chosen for it, not on its person's default. */
export function hasOwnModel(home: GookoHome, row: Pick<ConversationRow, "id" | "kind" | "userId">): boolean {
  let own: string | undefined;
  if (row.kind === "main") own = loadPersonSettings(home, row.userId).defaults.mainModel;
  else if (row.kind === "assistant") own = readAssistant(home, row.userId, assistantSlugFromId(row.id) ?? "")?.model;
  return own !== undefined && usableModel(home, own);
}

/** The notes taken from conversations and not yet sorted into a file, newest first. */
function recentNotes(dir: string): MemoryNote[] {
  // Listed like the others, so never a link to somewhere else.
  if (!memoryFiles(dir).includes(notesPath(dir))) return [];
  const lines = readFileSync(notesPath(dir), "utf8").split("\n");
  const dayAbove = (at: number) => {
    for (let i = at; i >= 0; i--) {
      const day = /^#+\s+(\d{4}-\d{2}-\d{2})\b/.exec(lines[i]!)?.[1];
      if (day) return day;
    }
    return undefined;
  };
  const notes = noteBlocks(lines).map((note): MemoryNote => {
    const [, own, words] = /^\s*(?:- )?(?:(\d{4}-\d{2}-\d{2})[\s:：]+)?([\s\S]*)$/.exec(withoutSourceMarks(note.text))!;
    const day = own ?? dayAbove(note.lines[0]!);
    const seq = sourceSeqs(note.text).at(-1);
    return { text: words!.trim(), ...(day ? { day } : {}), ...(seq ? { seq } : {}) };
  });
  return notes.reverse().slice(0, NOTES_SHOWN);
}

const read = (file: string) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
};

/** What an assistant remembers: the newest notes, and the files they are sorted into, the last changed first. */
export function assistantMemory({ store }: Pick<ProfileContext, "store">, conversation: string): AssistantMemory {
  const dir = longTermRow(store, conversation).cwd;
  const files = memoryFiles(dir)
    .filter((file) => file !== notesPath(dir))
    .flatMap((file) => {
      const text = read(file);
      if (text === undefined) return [];
      const { title } = chunkMarkdown(text);
      const path = relative(join(dir, "memory"), file).split(sep).join("/");
      return [{ path, title: title || basename(file, ".md"), updatedAt: Math.round(statSync(file).mtimeMs) }];
    });
  return { notes: recentNotes(dir), files: files.sort((a, b) => b.updatedAt - a.updatedAt || a.path.localeCompare(b.path)) };
}

/** One memory file as the person reads it: without its title, and without the numbers of the messages it rests on. */
export function assistantMemoryFile({ store }: Pick<ProfileContext, "store">, conversation: string, path: string): AssistantMemoryFile {
  const dir = longTermRow(store, conversation).cwd;
  // Only a file that is listed: the path comes from an app.
  const file = memoryFiles(dir).find((known) => relative(join(dir, "memory"), known).split(sep).join("/") === path);
  const text = file && read(file);
  if (!file || text === undefined) throw clientError("This memory was moved or merged. Refresh to see it.", "这条记忆已移动或合并，刷新后查看", "not_found");
  const { title } = chunkMarkdown(text);
  return { path, title: title || basename(file, ".md"), text: withoutSourceMarks(title ? text.replace(/^#\s+.*\n?/m, "") : text).trim() };
}
