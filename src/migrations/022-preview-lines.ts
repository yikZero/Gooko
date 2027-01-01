// A conversation's line in the lists is cleaned once, when it is stored. One stored before the rule was what it is now
// (with a table or code in it) is made again from the newest message that has words, as a new message would make it.
import type { DatabaseSync } from "node:sqlite";
import { commandText } from "../files/user-entry.ts";
import { extractPreview } from "../store-format.ts";
import type { Migration } from "../store-migrations.ts";

function up(db: DatabaseSync): void {
  const messages = db.prepare(`
    SELECT e.entry, c.command FROM entries e LEFT JOIN commands c ON c.key = e.command_key
    WHERE e.conversation_id = ? AND e.role IN ('user', 'assistant') ORDER BY e.seq DESC`);
  const set = db.prepare("UPDATE conversations SET last_preview = ? WHERE id = ?");
  const rows = db.prepare("SELECT id, last_preview AS line FROM conversations WHERE last_preview IS NOT NULL").all() as { id: string; line: string }[];
  for (const { id, line } of rows) {
    for (const { entry, command } of messages.iterate(id) as Iterable<{ entry: string; command: string | null }>) {
      const now = extractPreview(JSON.parse(entry), commandText(command))?.text;
      if (now === undefined) continue;
      if (now !== line) set.run(now, id);
      break;
    }
  }
}

export const migration: Migration = { version: 22, name: "a conversation's line is as its newest message makes it", up };
