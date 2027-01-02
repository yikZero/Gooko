// The records of src/tasks/hand-backs.ts, in a table of their own: a server from before it opens the database as ever.
import type { DatabaseSync } from "node:sqlite";
import type { HandBack, HandBackRows } from "./hand-backs.ts";

type Sql = {
  readonly task: string;
  readonly assistant: string;
  readonly at: number;
  readonly until: number | null;
  readonly over: number;
  readonly todo: string | null;
};
const rowOf = (row: Sql): HandBack => ({ ...row, over: row.over === 1 });

export class SqliteHandBackRows implements HandBackRows {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS hand_backs (
      task TEXT PRIMARY KEY, assistant TEXT NOT NULL, at INTEGER NOT NULL, until INTEGER, over INTEGER NOT NULL, todo TEXT)`);
  }

  get(task: string): HandBack | undefined {
    const row = this.#db.prepare("SELECT * FROM hand_backs WHERE task = ?").get(task) as Sql | undefined;
    return row && rowOf(row);
  }

  set({ task, assistant, at, until, over, todo }: HandBack): void {
    this.#db
      .prepare("INSERT OR REPLACE INTO hand_backs (task, assistant, at, until, over, todo) VALUES (?, ?, ?, ?, ?, ?)")
      .run(task, assistant, at, until, over ? 1 : 0, todo);
  }

  delete(task: string): void {
    this.#db.prepare("DELETE FROM hand_backs WHERE task = ?").run(task);
  }

  all(): HandBack[] {
    return (this.#db.prepare("SELECT * FROM hand_backs ORDER BY at, task").all() as Sql[]).map(rowOf);
  }
}
