// Which pull requests a task has: the one list its title, the task list, its details, finishing it and cleaning up after
// it read. A pull request is one task's: the one whose worktree its branch was committed in, whatever other task names
// it. What is found on GitHub is written here (src/sessions/pr-look.ts, src/sessions/pr-follow.ts); a look that got no
// answer writes nothing, so what was known stays.
import type { DatabaseSync } from "node:sqlite";
import type { ConversationPrSummary, PrBadge, PrInfo } from "../protocol.ts";
import { prKey } from "../shared/pr-address.ts";
import { prBadgeOf, prSummaryFromInfo, urgentTone } from "../shared/pr-tone.ts";
import { TaskChecks } from "./checks.ts";

/**
 * How a pull request came to be a task's, the strongest first: its person chose to follow it there; its branch was
 * committed in the task's worktree (or is the task's own); the task names it among its pages.
 */
export type PrClaim = "chosen" | "worked" | "named";
const RANK: Readonly<Record<PrClaim, number>> = { named: 1, worked: 2, chosen: 3 };

/** Where a task's pull requests stand together. */
export interface PrsStanding {
  /** One still waits on review or merge. */
  readonly open: boolean;
  /** None does, and at least one was merged: those closed without a merge are over too. */
  readonly merged: boolean;
}

/** A merge that may finish the task: the one shown for it, and what became of them all. */
export interface PrsMerged {
  readonly number: number;
  readonly merged: readonly number[];
  readonly closed: readonly number[];
}

interface Row {
  readonly key: string;
  readonly claim: PrClaim;
  /** Merged before this list was kept: shown, but no news that finishes a task. */
  readonly past: boolean;
  readonly info: PrInfo;
}
type Sql = {
  readonly key: string;
  readonly conversation_id: string;
  readonly claim: PrClaim;
  readonly past: number;
  readonly info: string;
};

/** Since when this list is kept (ms), and what kept one pull request per session before it. */
const SINCE = "task-prs-since";
const ONE_PER_SESSION = "pr-summaries";

const isOpen = (pr: Pick<PrInfo, "state">): boolean => pr.state === "OPEN" || pr.state === "DRAFT";
const PLACE: Readonly<Record<string, number>> = { OPEN: 0, DRAFT: 0, MERGED: 1 };
const when = (pr: PrInfo): number => (isOpen(pr) ? pr.createdAt : pr.endedAt) ?? 0;
/** The open ones first, the newest first; then the merged and the closed, the last to end first. */
const order = (a: Row, b: Row): number =>
  (PLACE[a.info.state] ?? 2) - (PLACE[b.info.state] ?? 2) || when(b.info) - when(a.info) || b.info.number - a.info.number;

export class TaskPrs {
  readonly #db: DatabaseSync;
  readonly #rows = new Map<string, readonly Row[]>();
  readonly #since: number;
  /** How the checks of the open ones stood when last read. */
  readonly checks: TaskChecks;
  /** What a list or a card shows of a task's pull requests changed. */
  onChange?: () => void;
  /** A pull request was written down for a session (the search finds it by that). */
  onRecorded?: (id: string, pr: PrInfo) => void;

  constructor(db: DatabaseSync, now = Date.now()) {
    this.#db = db;
    this.checks = new TaskChecks(db);
    db.exec(`
      CREATE TABLE IF NOT EXISTS task_prs (
        key TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        claim TEXT NOT NULL,
        past INTEGER NOT NULL DEFAULT 0,
        info TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_task_prs_conversation ON task_prs (conversation_id);
    `);
    db.prepare("INSERT OR IGNORE INTO kv (k, v) VALUES (?, ?)").run(SINCE, String(now));
    this.#since = Number((db.prepare("SELECT v FROM kv WHERE k = ?").get(SINCE) as { v: string }).v);
    this.#takeOver();
  }

  /**
   * What the server before this list kept, one pull request for each session: taken over where the list has none of it,
   * and left as it is, so that server finds it again after a rollback. The others a session has are found by the look
   * every open task gets when the server starts.
   */
  #takeOver(): void {
    const raw = (this.#db.prepare("SELECT v FROM kv WHERE k = ?").get(ONE_PER_SESSION) as { v: string } | undefined)?.v;
    let kept: Record<string, ConversationPrSummary>;
    try {
      kept = JSON.parse(raw ?? "{}") as Record<string, ConversationPrSummary>;
    } catch {
      return;
    }
    const add = this.#db.prepare(`
      INSERT OR IGNORE INTO task_prs (key, conversation_id, claim, past, info)
      SELECT ?, id, 'worked', ?, ? FROM conversations WHERE id = ? AND kind = 'session' AND status != 'archived'`);
    for (const [id, pr] of Object.entries(kept)) {
      if (typeof pr?.number !== "number" || typeof pr.url !== "string") continue;
      const { checks, ...rest } = pr;
      const count = (verdict: ConversationPrSummary["checks"]) => (checks === verdict ? 1 : 0);
      const counted = checks && { total: 1, passed: count("pass"), failed: count("fail"), pending: count("pending"), items: [] };
      const info: PrInfo = { ...rest, ...(counted ? { checks: counted } : {}) };
      add.run(prKey(pr.url), pr.state === "MERGED" ? 1 : 0, JSON.stringify(info), id);
    }
  }

  #of(id: string): readonly Row[] {
    const known = this.#rows.get(id);
    if (known) return known;
    const rows = (this.#db.prepare("SELECT * FROM task_prs WHERE conversation_id = ?").all(id) as Sql[])
      .map((row): Row => ({ key: row.key, claim: row.claim, past: row.past === 1, info: JSON.parse(row.info) as PrInfo }))
      .sort(order);
    this.#rows.set(id, rows);
    return rows;
  }

  /** A task's pull requests: the open ones first, the newest first; then the merged, then the closed. */
  of(id: string): readonly PrInfo[] {
    return this.#of(id).map((row) => row.info);
  }

  /** Its merged pull requests whose branch was its own work. */
  mergedWork(id: string): readonly PrInfo[] {
    return this.#of(id).flatMap((row) => (row.info.state === "MERGED" && row.claim !== "named" ? [row.info] : []));
  }

  /** The one shown for a task: the newest open one, else the last merged, else the last closed; with how many are open when several are. */
  badge(id: string): PrBadge | undefined {
    const [first, ...others] = this.#of(id).map((row) => prBadgeOf(prSummaryFromInfo(row.info)));
    const open = first ? [first, ...others].filter(isOpen) : [];
    return first && { ...first, ...(open.length > 1 ? { open: { count: open.length, tone: urgentTone(open.map((pr) => pr.tone)) } } : {}) };
  }

  standing(id: string): PrsStanding {
    const prs = this.of(id);
    const open = prs.some(isOpen);
    return { open, merged: !open && prs.some((pr) => pr.state === "MERGED") };
  }

  /** What finishes a task: none of its pull requests is open, and one was merged since this list is kept. */
  merged(id: string): PrsMerged | undefined {
    const rows = this.#of(id);
    if (!this.standing(id).merged || !rows.some((row) => row.info.state === "MERGED" && !row.past)) return undefined;
    const numbers = (state: string) => rows.flatMap((row) => (row.info.state === state ? [row.info.number] : [])).sort((a, b) => a - b);
    return { number: rows[0]!.info.number, merged: numbers("MERGED"), closed: numbers("CLOSED") };
  }

  /**
   * Writes a pull request down for a task, as just read from GitHub. One that is another task's stays there, unless this
   * claim is the stronger, or that task is finished and the pull request still open: its work goes on here. One that
   * ended before the task began is what its branch's name was used for before, not its work.
   */
  record(id: string, pr: PrInfo, claim: PrClaim): void {
    const key = prKey(pr.url);
    const row = this.#db.prepare("SELECT * FROM task_prs WHERE key = ?").get(key) as Sql | undefined;
    // Asked only of one that is new to the task: this clock and GitHub's differ.
    if (row?.conversation_id !== id && claim === "worked" && pr.endedAt && pr.endedAt <= this.#begun(id)) return;
    const before = row && (JSON.parse(row.info) as PrInfo);
    const stronger = !row || RANK[claim] > RANK[row.claim];
    const moves = row !== undefined && row.conversation_id !== id && (stronger || (isOpen(pr) && claim !== "named" && this.#over(row.conversation_id)));
    const owner = !row || moves ? id : row.conversation_id;
    const past = row ? row.past === 1 : pr.state === "MERGED" && (pr.endedAt ?? 0) < this.#since;
    // What this reading does not say stays as it was, but for the checks: none is an answer too.
    const info: PrInfo = JSON.parse(JSON.stringify({ ...before, checks: undefined, ...pr }));
    const next = { claim: moves || (owner === id && stronger) ? claim : row!.claim, info: JSON.stringify(info) };
    if (row && row.conversation_id === owner && row.claim === next.claim && row.info === next.info) return;
    const touched = [...new Set([owner, row?.conversation_id ?? owner])];
    const shown = () => JSON.stringify(touched.map((one) => [this.badge(one), this.standing(one)]));
    const was = shown();
    this.#db
      .prepare(
        `INSERT INTO task_prs (key, conversation_id, claim, past, info) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (key) DO UPDATE SET conversation_id = excluded.conversation_id, claim = excluded.claim, info = excluded.info`,
      )
      .run(key, owner, next.claim, past ? 1 : 0, next.info);
    for (const one of touched) this.#rows.delete(one);
    this.onRecorded?.(owner, info);
    if (shown() !== was) this.onChange?.();
  }

  /** The same of one that is on the list, whoever's it is; one that is not stays off it. */
  seen(pr: PrInfo): void {
    const row = this.#db.prepare("SELECT conversation_id, claim FROM task_prs WHERE key = ?").get(prKey(pr.url)) as Sql | undefined;
    if (row) this.record(row.conversation_id, pr, row.claim);
  }

  #begun(id: string): number {
    return (this.#db.prepare("SELECT created_at FROM conversations WHERE id = ?").get(id) as { created_at: number } | undefined)?.created_at ?? 0;
  }

  /** Whether a task is finished or its folder put away. */
  #over(id: string): boolean {
    const row = this.#db.prepare("SELECT status, done_at FROM conversations WHERE id = ?").get(id) as { status: string; done_at: number | null } | undefined;
    return !row || row.status === "archived" || row.done_at !== null;
  }
}
