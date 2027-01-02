// Finds a session's pull requests and writes them on its task's list (src/tasks/prs.ts): those of the branches it worked
// on in its worktrees (src/projects/worked-branches.ts), those its task names among its pages, those its person chose to
// follow. One query for all of it, after each of its turns, when its details are opened, and when its task is about to
// be finished or cleaned up. A look counts only when GitHub answered all of it: otherwise the list stays as it is,
// nothing is finished by it, and it is tried again.

import { existsSync, realpathSync } from "node:fs";
import { sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { ConversationHost } from "../conversations.ts";
import { botLogin, readApp } from "../github-app/saved.ts";
import { type GookoHome, serverEnv } from "../home.ts";
import { log } from "../log.ts";
import { git } from "../projects/common.ts";
import { resolveGitHubContext } from "../projects/github.ts";
import { lookUpPrs, type PrQuestion } from "../projects/pr-lookup.ts";
import { workedBranches } from "../projects/worked-branches.ts";
import { loadProjects, worktreeBranches } from "../projects.ts";
import type { PrInfo } from "../protocol.ts";
import { cut } from "../shared/message-format.ts";
import { prAddress, samePr } from "../shared/pr-address.ts";
import type { ConversationRow, Store } from "../store.ts";
import { sessionPrFolders } from "./pr-folders.ts";
import { loadFollowState } from "./pr-follow-state.ts";

const MINUTE = 60_000;
/** A session at work whose pushed branch has no pull request yet is looked at again this often. */
const TICK_MS = 3 * MINUTE;
/** A look GitHub did not answer is tried again after this long. */
export const RETRY_MS = 15 * MINUTE;
/** What finishes a task is a look begun this long after its turn ended: a pull request just opened has reached GitHub by then. */
export const AFTER_TURN_MS = 10_000;
/** At the start of the server the sessions are looked at one after the other. */
const START_GAP_MS = 2_000;
/** Details opened or refreshed again within this long show what the look before found. */
const FRESH_MS = 15_000;

interface PrLookDeps {
  readonly home: GookoHome;
  readonly store: Store;
  readonly host: Pick<ConversationHost, "isRunning">;
  /** A look someone waited for came back: what goes by it looks again. */
  readonly onLooked: () => void;
  readonly lookUp?: typeof lookUpPrs;
  readonly now?: () => number;
}

/** Of one session, while the server runs. */
interface Looked {
  /** When its last turn began or ended: a look from before says nothing of what that turn opened. */
  turnAt: number;
  /** When the last look that was answered began, and the last that was not. */
  answeredAt?: number;
  failedAt?: number;
  /** The look on its way, and when it began. */
  going?: { readonly since: number; readonly done: Promise<boolean> };
  timer?: NodeJS.Timeout;
}

/** Of a task's pull requests, the one of a branch in the repository of a folder: another repository may have a branch of that name. */
export async function prOfBranch(prs: readonly PrInfo[], cwd: string, base: string | undefined, branch: string): Promise<PrInfo | undefined> {
  const its = prs.filter((pr) => pr.headRef === branch);
  if (!its.length) return undefined;
  const { targetRepo } = await resolveGitHubContext(cwd, base);
  return its.find((pr) => {
    const at = prAddress(pr.url);
    return !targetRepo || (at && `${at.owner}/${at.name}`.toLowerCase() === targetRepo.toLowerCase());
  });
}

export class PrLook {
  readonly #deps: PrLookDeps;
  readonly #lookUp: typeof lookUpPrs;
  readonly #now: () => number;
  readonly #sessions = new Map<string, Looked>();
  #clock: NodeJS.Timeout | undefined;
  #ticking = false;
  #stopped = false;

  constructor(deps: PrLookDeps) {
    this.#deps = deps;
    this.#lookUp = deps.lookUp ?? lookUpPrs;
    this.#now = deps.now ?? Date.now;
  }

  /** Every open task is looked at once, for what happened while the server was away; then those `tick` says. */
  start(): void {
    for (const [i, row] of this.#open().entries()) this.want(row.id, this.#now() + i * START_GAP_MS);
    this.#clock = setInterval(() => void this.tick(), TICK_MS);
    this.#clock.unref();
  }

  stop(): void {
    this.#stopped = true;
    clearInterval(this.#clock);
    for (const { timer } of this.#sessions.values()) clearTimeout(timer);
  }

  #of(id: string): Looked {
    const known = this.#sessions.get(id);
    if (known) return known;
    const fresh: Looked = { turnAt: Number.NEGATIVE_INFINITY };
    this.#sessions.set(id, fresh);
    return fresh;
  }

  #open(): ConversationRow[] {
    return this.#deps.store.listActiveConversations().filter((row) => row.kind === "session" && row.status === "ready" && !row.doneAt);
  }

  /** A turn of the session began: it may open a pull request. */
  turnStarted(id: string): void {
    this.#of(id).turnAt = this.#now();
  }

  /** A turn ended: what it opened shows at once. */
  turnEnded(id: string): void {
    this.#of(id).turnAt = this.#now();
    void this.look(id).then((answered) => {
      if (!answered) this.#wantIfOpen(id);
    });
  }

  #wantIfOpen(id: string): void {
    const row = this.#deps.store.conversation(id);
    if (row?.status === "ready" && !row.doneAt) this.want(id);
  }

  /** Its folder was put away, or it is gone. */
  forget(id: string): void {
    clearTimeout(this.#sessions.get(id)?.timer);
    this.#sessions.delete(id);
  }

  /** Whether the list is known to be whole: GitHub answered a look begun after the session's last turn, and not in its first moments. */
  sure(id: string): boolean {
    const { turnAt, answeredAt } = this.#of(id);
    return answeredAt !== undefined && answeredAt >= turnAt + AFTER_TURN_MS && !this.#deps.host.isRunning(id);
  }

  /** Resolves once it is `sure`, or GitHub did not answer a look that could have made it so. */
  async surely(id: string): Promise<void> {
    if (this.sure(id)) return;
    const session = this.#of(id);
    const wait = session.turnAt + AFTER_TURN_MS - this.#now();
    // A timer may be a moment early.
    if (wait > 0) await sleep(wait + 10, undefined, { ref: false });
    // One begun too soon to count is not joined.
    if (session.going && session.going.since < session.turnAt + AFTER_TURN_MS) await session.going.done;
    if (!this.#stopped && !this.sure(id)) await this.look(id);
  }

  /** Someone waits for it to be `sure`: looked at as soon as that can be so, and again later for as long as GitHub does not answer. */
  want(id: string, notBefore = 0): void {
    const session = this.#of(id);
    if (session.timer || this.#stopped) return;
    const now = this.#now();
    const from = Math.max(notBefore, session.turnAt + AFTER_TURN_MS, (session.failedAt ?? Number.NEGATIVE_INFINITY) + RETRY_MS);
    session.timer = setTimeout(
      () => {
        session.timer = undefined;
        void this.look(id).then((answered) => {
          if (this.#sessions.get(id) !== session || this.#stopped) return;
          if (answered) this.#deps.onLooked();
          else this.#wantIfOpen(id);
        });
      },
      Math.max(0, from - now),
    );
    session.timer.unref();
  }

  /** The same for one shown again and again: a look of a moment ago will do. */
  async recent(id: string): Promise<boolean> {
    const { turnAt, answeredAt } = this.#of(id);
    return answeredAt !== undefined && answeredAt > turnAt && this.#now() - answeredAt < FRESH_MS ? true : this.look(id);
  }

  /** Looks now; false when GitHub did not answer, or the session is not there to look at. */
  look(id: string): Promise<boolean> {
    const session = this.#of(id);
    // One on its way since before the last turn ended may have missed what that turn opened.
    if (session.going && session.going.since >= session.turnAt) return session.going.done;
    const since = this.#now();
    const done = this.#look(id)
      .catch((error: unknown) => {
        log.warn("pr-look", "looking for its PRs failed", { conversation: id, error: cut(String(error), 300) });
        return false;
      })
      .then((answered) => {
        if (session.going?.done === done) session.going = undefined;
        if (answered) {
          session.answeredAt = Math.max(session.answeredAt ?? since, since);
          session.failedAt = undefined;
        } else session.failedAt = this.#now();
        return answered;
      });
    session.going = { since, done };
    return done;
  }

  async #look(id: string): Promise<boolean> {
    const { home, store } = this.#deps;
    const row = store.conversation(id);
    if (row?.kind !== "session" || row.status !== "ready") return false;
    const branches = await this.#branches(row);
    // One that was merged stays so, once it was read whole.
    const known = store.prs.of(id).flatMap((pr) => (pr.state === "MERGED" && pr.title !== undefined ? [] : [pr.url]));
    const chosen = loadFollowState(store, id).approved ?? [];
    const named = (store.tasks.get(id)?.resources ?? []).flatMap((page) => (page.link ? (prAddress(page.link)?.url ?? []) : []));
    const urls = [...chosen, ...named, ...known];
    if (!urls.length && !branches.some((one) => one.names.length)) return true;
    const answer = await this.#lookUp({ branches, urls }, serverEnv(home));
    // Put away while GitHub answered: its list is written no more.
    if (!answer || store.conversation(id)?.status !== "ready") return false;
    const its = (urls: readonly string[], pr: Pick<PrInfo, "url">) => urls.some((url) => samePr(url, pr.url));
    // Only a page of the task's may be one nobody can read here: it is not one its own account opened.
    if (answer.unread.some((url) => its([...chosen, ...known], { url }))) return false;
    const app = readApp(home.root, row.userId);
    const own = new Set([answer.viewer, ...(app ? [botLogin(app.slug)] : [])]);
    for (const pr of answer.ofBranches) store.prs.record(id, pr, "worked");
    for (const pr of answer.named) {
      if (its(chosen, pr)) store.prs.record(id, pr, "chosen");
      // A page of the task's may as well be a pull request it was about: only one opened for it, by its own account.
      else if (its(named, pr) && own.has(pr.author ?? "") && (pr.createdAt ?? 0) > row.createdAt) store.prs.record(id, pr, "named");
      else if (its(known, pr)) store.prs.seen(pr);
    }
    return true;
  }

  async #branches(row: ConversationRow): Promise<PrQuestion["branches"]> {
    const project = row.project ? loadProjects(this.#deps.home).find((p) => p.id === row.project) : undefined;
    const repoOf = new Map(row.workspaces.map((ws) => [ws.path, ws.repo]));
    const folders = sessionPrFolders(row, project);
    const own = Promise.all(
      folders.map(async ({ path, branch, base }) => {
        const from = base ? { base } : {};
        const repo = repoOf.get(path);
        if (!existsSync(path)) return { cwd: repo && existsSync(repo) ? repo : path, ...from, names: repo && existsSync(repo) ? [branch] : [] };
        // The one it was made on, and those committed on: not one it is only on to look at.
        return { cwd: path, ...from, names: [...new Set([branch, ...(await workedBranches(path, branch, base)).branches])] };
      }),
    );
    // Worktrees its agent made with git, beside the session's own: nobody wrote them down, but its folder is no one else's.
    const beside = [...new Set(folders.map((one) => repoOf.get(one.path)))].map(async (repo) => {
      if (!repo || !row.sessionDir || !existsSync(row.sessionDir) || !existsSync(repo)) return [];
      const inside = realpathSync(row.sessionDir) + sep;
      const known = new Set(folders.flatMap(({ path }) => (existsSync(path) ? [realpathSync(path)] : [])));
      const base = folders.find((one) => repoOf.get(one.path) === repo)?.base;
      const made = (await worktreeBranches(repo)).filter(({ path }) => path.startsWith(inside) && !known.has(path));
      return Promise.all(
        made.map(async ({ path }) => ({ cwd: path, ...(base ? { base } : {}), names: [...(await workedBranches(path, undefined, base)).branches] })),
      );
    });
    return [...(await own), ...(await Promise.all(beside)).flat()];
  }

  /**
   * Sessions still at work: one that pushed a branch without a pull request on the list is looked at, so a long turn's
   * pull request shows before it ends. Which those are is read from its worktree, without a request.
   */
  async tick(): Promise<void> {
    if (this.#ticking || this.#stopped) return;
    this.#ticking = true;
    try {
      for (const row of this.#open()) {
        if (!this.#deps.host.isRunning(row.id)) continue;
        if (await this.#pushedWithoutPr(row).catch(() => false)) await this.look(row.id);
      }
    } finally {
      this.#ticking = false;
    }
  }

  async #pushedWithoutPr(row: ConversationRow): Promise<boolean> {
    const shown = new Set(this.#deps.store.prs.of(row.id).map((pr) => pr.headRef));
    for (const { cwd, names } of await this.#branches(row)) {
      const missing = names.filter((name) => !shown.has(name));
      if (missing.length && (await git(cwd, ["for-each-ref", "--count=1", "--format=%(refname)", ...missing.map((name) => `refs/remotes/*/${name}`)])))
        return true;
    }
    return false;
  }
}
