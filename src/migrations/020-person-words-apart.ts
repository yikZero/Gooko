// What an assistant hands out keeps its person's own words beside its brief (`said`), not written into it. The messages
// stored so far are taken apart once, here; nothing else looks for the words in a message.
import type { DatabaseSync } from "node:sqlite";
import type { Migration } from "../store-migrations.ts";

const LIKE = "%Your person''s own words that led to this, word for word.%";
/** The block at the end of the message: a line for the model, then the words, quoted. */
const HANDED = /^([\s\S]*)\n\n---\nYour person's own words that led to this, word for word\.[^\n]*\n\n((?:>[^\n]*(?:\n|$))+)$/;

function split(message: unknown): { readonly brief: string; readonly said: readonly string[] } | undefined {
  const [, brief, quoted] = (typeof message === "string" && HANDED.exec(message)) || [];
  if (brief === undefined || quoted === undefined) return undefined;
  const said = quoted
    .replace(/^> ?/gm, "")
    .trimEnd()
    .split("\n\n---\n\n")
    .filter((text) => text.trim());
  return said.length > 0 ? { brief, said } : undefined;
}

function up(db: DatabaseSync): void {
  db.exec("ALTER TABLE conversations ADD COLUMN first_said TEXT");
  const setCommand = db.prepare("UPDATE commands SET command = ? WHERE key = ?");
  for (const row of db.prepare(`SELECT key, command FROM commands WHERE intent = 'peer' AND command LIKE '${LIKE}'`).all() as {
    key: string;
    command: string;
  }[]) {
    const command = JSON.parse(row.command) as { message?: unknown };
    const parts = split(command.message);
    if (parts) setCommand.run(JSON.stringify({ ...command, message: parts.brief, said: parts.said }), row.key);
  }
  const setFirst = db.prepare("UPDATE conversations SET first_message = ?, first_said = ? WHERE id = ?");
  const waiting = db.prepare(`SELECT id, first_message FROM conversations WHERE origin = 'gooko' AND first_message LIKE '${LIKE}'`).all();
  for (const row of waiting as { id: string; first_message: string }[]) {
    const parts = split(row.first_message);
    if (parts) setFirst.run(parts.brief, JSON.stringify(parts.said), row.id);
  }
}

export const migration: Migration = { version: 20, name: "the person's words are apart from the brief", up };
