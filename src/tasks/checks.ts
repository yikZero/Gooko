// Where the checks of the tasks' open pull requests stood when last read (src/sessions/checks-watch.ts reads them), and
// which result of them the task's assistant was told: once for a commit and a result, also across a restart.
import type { DatabaseSync } from "node:sqlite";
import type { ChecksVerdict } from "../projects/pr-checks.ts";
import { prKey } from "../shared/pr-address.ts";

export interface ChecksRow extends ChecksVerdict {
  readonly head: string;
  /** When this commit was first seen. */
  readonly since: number;
  /** When this verdict was first read of it. */
  readonly at: number;
  /** The result its assistant heard of (`resultKey`). */
  readonly told?: string;
}

export const resultKey = (row: Pick<ChecksRow, "head" | "verdict">): string => `${row.head}:${row.verdict}`;

export class TaskChecks {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    db.exec("CREATE TABLE IF NOT EXISTS pr_checks (key TEXT PRIMARY KEY, state TEXT NOT NULL, told TEXT)");
  }

  of(url: string): ChecksRow | undefined {
    const row = this.#db.prepare("SELECT state, told FROM pr_checks WHERE key = ?").get(prKey(url)) as { state: string; told: string | null } | undefined;
    return row && { ...(JSON.parse(row.state) as ChecksRow), ...(row.told ? { told: row.told } : {}) };
  }

  /** Written as just read; whether that says anything new. */
  record(url: string, head: string, verdict: ChecksVerdict, now: number): boolean {
    const before = this.of(url);
    const { told: _told, ...was } = before ?? {};
    const same = before?.head === head ? before : undefined;
    const at = same?.verdict === verdict.verdict ? same.at : now;
    const state = JSON.stringify({ ...verdict, head, since: same?.since ?? now, at } satisfies ChecksRow);
    if (before && JSON.stringify({ ...was }) === state) return false;
    this.#db.prepare("INSERT INTO pr_checks (key, state) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET state = excluded.state").run(prKey(url), state);
    return true;
  }

  tell(url: string, key: string): void {
    this.#db.prepare("UPDATE pr_checks SET told = ? WHERE key = ?").run(key, prKey(url));
  }

  /** It was merged or closed: its checks say nothing any more. */
  forget(url: string): void {
    this.#db.prepare("DELETE FROM pr_checks WHERE key = ?").run(prKey(url));
  }
}
