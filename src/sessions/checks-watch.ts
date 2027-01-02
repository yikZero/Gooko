// Watches the checks of every open task's open pull requests, whoever they are for and whether or not a pull request is
// followed (src/sessions/pr-follow.ts, which has a session handle what is on its own). What comes of them goes to one
// party: a failure of a followed pull request to its session; else to the assistant that has the task
// (src/tasks/hand-backs.ts); else nobody is told, and the task's row says it.
import { type GookoHome, serverEnv } from "../home.ts";
import { log } from "../log.ts";
import { fetchPrChecks, judgeChecks, type PrChecksRead } from "../projects/pr-checks.ts";
import { checkStatus, latestChecks } from "../projects/pr-watch.ts";
import { loadProjects } from "../projects.ts";
import type { PrInfo } from "../protocol.ts";
import { cut } from "../shared/message-format.ts";
import { samePr } from "../shared/pr-address.ts";
import type { Store } from "../store.ts";
import { type ChecksRow, resultKey } from "../tasks/checks.ts";
import { type HandBacks, LATE_MS } from "../tasks/hand-backs.ts";
import { followsPr, loadFollowState } from "./pr-follow-state.ts";
import type { PrLook } from "./pr-look.ts";

/** Checks that run are read again this often. */
export const RUNNING_MS = 60_000;
/** The other open pull requests: so soon a merge shows. */
export const OPEN_MS = 3 * 60_000;

/** One open pull request of a task, with its checks as last read. */
interface OpenPr extends ChecksRow {
  readonly pr: PrInfo;
  /** Its session is to be told of the failure or the conflict, and was not yet. Not for ever: it is woken only so often a day. */
  readonly forSession: boolean;
}

function openPrs(store: Store, task: string, now: number): OpenPr[] {
  return store.prs.of(task).flatMap((pr) => {
    if (pr.state !== "OPEN") return [];
    const row = store.checks.of(pr.url);
    if (!row) return [];
    // A newer commit was seen elsewhere than was read here: its checks have yet to begin.
    const read: ChecksRow =
      pr.headSha && pr.headSha !== row.head ? { ...row, verdict: "pending", failed: [], head: pr.headSha, since: Number.POSITIVE_INFINITY } : row;
    const bad = read.verdict === "fail" || read.verdict === "conflict";
    return [{ ...read, pr, forSession: bad && now - read.since < LATE_MS && !sessionHeard(store, task, pr.url, read.head) }];
  });
}

/** Whether nobody has to tell a pull request's session what stands in its way: it is not followed, or the session heard of it. */
function sessionHeard(store: Store, task: string, url: string, head: string): boolean {
  const state = loadFollowState(store, task);
  if (!followsPr(state, url)) return true;
  const seen = Object.entries(state.prs).find(([one]) => samePr(one, url))?.[1];
  return seen?.ids.some((key) => key.startsWith(`f${head}:`) || key === `x${head}`) === true;
}

/** What `HandBacksDeps.checks` asks. */
export function checksFor(store: Store, task: string, now: number): "waits" | "untold" | "quiet" {
  const open = openPrs(store, task, now);
  const result = open.some((one) => (one.verdict === "fail" || one.verdict === "conflict") && !one.forSession);
  const waits = open.some((one) => one.forSession || (one.verdict === "pending" && now - one.since < LATE_MS));
  if (waits && !result) return "waits";
  return open.some((one) => one.verdict !== "none" && one.told !== resultKey(one)) ? "untold" : "quiet";
}

export interface ChecksStand {
  readonly pending: boolean;
  /** What stands in the way of a merge, if anything: the checks that failed, by name, and the pull requests with a conflict. */
  readonly bad?: {
    readonly failed: readonly string[];
    readonly conflicts: readonly number[] /** All of it is for its session to settle. */;
    readonly forSession: boolean;
  };
}

/** How the checks of a task's open pull requests stand, for its row; undefined: none was read. */
export function checksOf(store: Store, task: string, now: number): ChecksStand | undefined {
  const open = openPrs(store, task, now);
  if (!open.length) return undefined;
  const pending = open.some((one) => one.verdict === "pending");
  const all = open.filter((one) => one.verdict === "fail" || one.verdict === "conflict");
  if (!all.length) return { pending };
  const theirs = all.filter((one) => !one.forSession);
  const shown = theirs.length ? theirs : all;
  return {
    pending,
    bad: {
      failed: [...new Set(shown.flatMap((one) => (one.verdict === "fail" ? one.failed.map(({ name }) => name) : [])))],
      conflicts: shown.flatMap((one) => (one.verdict === "conflict" ? [one.pr.number] : [])),
      forSession: !theirs.length,
    },
  };
}

const isLate = (one: OpenPr, now: number): boolean => one.verdict === "pending" && now - one.since >= LATE_MS;

function lineOf(one: OpenPr, now: number): string {
  const { pr, verdict, failed, pending, required, optionalFailed, optionalPending, forSession } = one;
  const name = `PR #${pr.number} (${pr.url})`;
  const checks = required ? "required checks" : "checks";
  const others = [
    ...(optionalFailed.length ? [`failed: ${optionalFailed.join(", ")}`] : []),
    ...(optionalPending.length ? [`still running: ${optionalPending.join(", ")}`] : []),
  ];
  const rest = others.length ? ` Not required, ${others.join("; ")}.` : "";
  const toFix = forSession ? " Its session is told of this and fixes it." : "";
  if (verdict === "conflict") return `${name} conflicts with its base branch; GitHub starts no checks until that is resolved.${toFix}`;
  if (verdict === "fail")
    return `${name}: ${checks} failed: ${failed.map((one) => (one.url ? `${one.name} (${one.url})` : one.name)).join(", ")}.${toFix}${rest}`;
  if (isLate(one, now))
    return `${name}: no result of its ${checks} for an hour, still waiting for: ${pending.join(", ")}. You are not woken for them again: see what holds them up.`;
  if (verdict === "pending") return `${name}: ${checks} still running: ${pending.join(", ")}. You are woken with their result; do not wait for it.`;
  return `${name}: ${checks} passed.${rest}`;
}

/** What an assistant reads of a task's checks beside its result, or when they have one; told from then on. */
export function tellChecks(store: Store, task: string, now: number): string | undefined {
  const open = openPrs(store, task, now).filter((one) => one.verdict !== "none");
  for (const one of open) if (one.verdict !== "pending" || isLate(one, now)) store.checks.tell(one.pr.url, resultKey(one));
  return open.length ? open.map((one) => lineOf(one, now)).join("\n") : undefined;
}

interface ChecksWatchDeps {
  readonly home: GookoHome;
  readonly store: Store;
  readonly handBacks: HandBacks;
  readonly look: Pick<PrLook, "look" | "sure">;
  /** What goes by the tasks' pull requests looks again, at once. */
  readonly sync: () => void;
  readonly fetch?: typeof fetchPrChecks;
  readonly now?: () => number;
}

export class ChecksWatch {
  readonly #deps: ChecksWatchDeps;
  readonly #now: () => number;
  #clock: NodeJS.Timeout | undefined;
  #allReadAt = Number.NEGATIVE_INFINITY;
  #ticking = false;
  #stopped = false;

  constructor(deps: ChecksWatchDeps) {
    this.#deps = deps;
    this.#now = deps.now ?? Date.now;
  }

  start(): void {
    this.#clock = setInterval(() => void this.tick(), RUNNING_MS);
    this.#clock.unref();
  }

  stop(): void {
    this.#stopped = true;
    clearInterval(this.#clock);
  }

  #open(): string[] {
    const rows = this.#deps.store.listActiveConversations();
    return rows.filter((row) => row.kind === "session" && row.status === "ready" && !row.doneAt).map((row) => row.id);
  }

  async tick(): Promise<void> {
    if (this.#ticking || this.#stopped) return;
    this.#ticking = true;
    try {
      const { store } = this.#deps;
      const now = this.#now();
      const all = now - this.#allReadAt >= OPEN_MS;
      if (all) this.#allReadAt = now;
      // One never read is as good as running: a pull request just opened.
      const running = (id: string) =>
        store.prs.of(id).some((pr) => pr.state === "OPEN" && !store.checks.of(pr.url)) || checksOf(store, id, now)?.pending === true;
      await this.read(this.#open().filter((id) => all || running(id)));
      // What a session was not told of in time shows without news from GitHub.
      if (all && !this.#stopped) this.#deps.sync();
    } catch (error) {
      log.warn("pr-look", "reading the checks of the open PRs failed", { error: cut(String(error), 300) });
    } finally {
      this.#ticking = false;
    }
    // Also when GitHub did not answer: a result waits for it only so long.
    if (!this.#stopped) this.#deps.handBacks.tick();
  }

  /** Reads the open pull requests of these tasks now, and has what comes of it go where it belongs. */
  async read(tasks: readonly string[]): Promise<void> {
    const { home, store, handBacks } = this.#deps;
    const taskOf = new Map(tasks.flatMap((id) => store.prs.of(id).flatMap((pr) => (pr.state === "OPEN" ? [[pr.url, id] as const] : []))));
    if (taskOf.size) {
      const read = await (this.#deps.fetch ?? fetchPrChecks)([...taskOf.keys()], serverEnv(home));
      if (this.#stopped) return;
      const projects = loadProjects(home);
      let news = false;
      for (const [url, pr] of read) {
        const project = store.conversation(taskOf.get(url)!)?.project;
        const ignored = projects.find((one) => one.id === project)?.prFollow.ignoredChecks ?? [];
        if (pr.state === "OPEN") news = store.checks.record(url, pr.head, judgeChecks(pr, ignored), this.#now()) || news;
        else store.checks.forget(url);
        store.prs.seen(infoOf(url, pr));
      }
      if (news) this.#deps.sync();
    }
    for (const id of tasks) handBacks.checksRead(id);
  }

  /** A task's turn ended with a result for its assistant, which waits for this: the turn may have opened a pull request, or pushed to one. */
  async handed(task: string): Promise<void> {
    await this.#deps.look.look(task);
    await this.read([task]).catch((error: unknown) => {
      log.warn("pr-look", "reading the checks of its PRs failed", { conversation: task, error: cut(String(error), 300) });
      this.#deps.handBacks.checksRead(task);
    });
  }

  /**
   * A turn of an assistant's ended. What it did on GitHub is read before the tasks it has looked at go on to their person:
   * one whose pull request it merged is finished, not first shown as theirs to merge.
   */
  async assistantEnded(assistant: string, how: "done" | "failed" | "stopped"): Promise<void> {
    const { store, handBacks, look, sync } = this.#deps;
    const its = this.#open().filter((id) => store.conversation(id)?.ownerConversation === assistant);
    try {
      await this.read(its);
      for (const id of its) if (store.prs.merged(id) && !look.sure(id)) await look.look(id);
    } catch (error) {
      log.warn("pr-look", "reading the open PRs after a turn failed", { conversation: assistant, error: cut(String(error), 300) });
    }
    if (this.#stopped) return;
    handBacks.turnEnded(assistant, how);
    sync();
  }
}

/** What a task's list keeps of a pull request as read here. */
function infoOf(url: string, pr: PrChecksRead): PrInfo {
  const items = latestChecks(pr).map((check) => ({ name: check.name, status: checkStatus(check.result), ...(check.url ? { url: check.url } : {}) }));
  const count = (status: string) => items.filter((item) => item.status === status).length;
  const mergeable = (["MERGEABLE", "CONFLICTING", "UNKNOWN"] as const).find((one) => one === pr.mergeable);
  return {
    number: pr.number,
    url,
    state: pr.state,
    draft: pr.draft,
    headSha: pr.head,
    ...(mergeable ? { mergeable } : {}),
    ...(pr.endedAt ? { endedAt: pr.endedAt } : {}),
    ...(items.length
      ? { checks: { total: items.length, passed: count("pass"), failed: count("fail"), pending: count("pending"), items: items.slice(0, 30) } }
      : {}),
  };
}
