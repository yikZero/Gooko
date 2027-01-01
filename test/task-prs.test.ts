// Which pull requests a task has (src/tasks/prs.ts), how they are found (src/sessions/pr-look.ts), and what goes by them:
// what the task shows, when it is finished by itself, and which local branches go with its folder.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { errorText } from "../src/client-errors.ts";
import { answer } from "../src/gooko/answers.ts";
import type { GookoRequestContext } from "../src/gooko/requests.ts";
import { mergeSessionPr } from "../src/projects/github.ts";
import { lookUpPrs, type PrAnswer, type PrQuestion } from "../src/projects/pr-lookup.ts";
import { branchesOf, workedBranches } from "../src/projects/worked-branches.ts";
import type { PrInfo } from "../src/protocol.ts";
import { archiveSession } from "../src/sessions/archive.ts";
import { AFTER_TURN_MS, PrLook } from "../src/sessions/pr-look.ts";
import { sessionAnswers } from "../src/sessions/requests.ts";
import { reviveSession } from "../src/sessions/revive.ts";
import type { Store } from "../src/store.ts";
import { mergedNote, TaskWatch } from "../src/tasks/watch.ts";
import { git, repoWithUpstream, scratch, TEST_MAIN, TEST_USER, testHome, testStore } from "./helpers.ts";
import { fakeSessionCtx } from "./session-ctx.ts";

const DAY = 86_400_000;
const address = (number: number, repo = "app") => `https://github.com/acme/${repo}/pull/${number}`;
const pr = (number: number, state: "OPEN" | "MERGED" | "CLOSED" = "OPEN", extra: Partial<PrInfo> = {}): PrInfo => ({
  number,
  url: address(number),
  title: `Change ${number}`,
  state,
  draft: false,
  author: "alice",
  createdAt: Date.now() + number,
  ...(state === "OPEN" ? {} : { endedAt: Date.now() + DAY + number }),
  ...extra,
});

/** A session in a real worktree, GitHub as a list of pull requests, and the tasks that go by what is found there. */
function setup(name: string) {
  const root = realpathSync(scratch(`task-prs-${name}`));
  const home = testHome(root);
  const file = join(root, "app.sqlite");
  const store = testStore(file);
  const repo = repoWithUpstream(root);
  const worktree = join(root, "wt", "app");
  git(repo, "worktree", "add", "-q", "-b", "alice/one", worktree, "HEAD");
  const add = (id: string, path = worktree, branch = "alice/one") =>
    store.upsertConversation({
      userId: TEST_USER,
      ownerConversation: TEST_MAIN,
      id,
      kind: "session",
      cwd: path,
      title: id,
      status: "ready",
      branch,
      workspaces: [{ repo, name: "app", path, git: true, worktree: true, branch, base: "HEAD", primary: true }],
    });
  add("s1");
  store.appendEntries("s1", [{ id: "e1", type: "message", message: { role: "assistant", content: [{ type: "text", text: "done" }] } } as { id: string }]);
  let now = Date.now();
  const running = new Set<string>();
  /** What GitHub has; `undefined`: it does not answer. */
  let github: PrInfo[] | undefined = [];
  /** Pull requests in a repository the account may not read. */
  const unreadable: string[] = [];
  const asked: PrQuestion[] = [];
  const lookUp = async (question: PrQuestion): Promise<PrAnswer | undefined> => {
    asked.push(question);
    const heads = new Set(question.branches.flatMap((one) => one.names));
    return (
      github && {
        ofBranches: github.filter((one) => heads.has(one.headRef ?? "")),
        named: github.filter((one) => question.urls.includes(one.url)),
        unread: question.urls.filter((url) => unreadable.includes(url)),
        viewer: "alice",
      }
    );
  };
  const looks = (of: Store) => new PrLook({ home, store: of, host: { isRunning: (id) => running.has(id) }, onLooked: () => undefined, lookUp, now: () => now });
  const look = looks(store);
  const host = { isRunning: (id: string) => running.has(id), conversationInfo: () => undefined, watchList: () => () => undefined };
  const watch = new TaskWatch(home, store, host as never, () => undefined);
  watch.prs = look;
  return {
    ...{ root, home, store, file, repo, worktree, look, looks, watch, host, running, asked, unreadable, add },
    /** The agent goes on to another branch and commits there. */
    work: (branch: string) => {
      if (git(worktree, "branch", "--show-current") !== branch) git(worktree, "checkout", "-q", "-b", branch, "HEAD");
      git(worktree, "commit", "-q", "--allow-empty", "-m", branch);
      return git(worktree, "rev-parse", "HEAD");
    },
    github: (prs: PrInfo[] | undefined) => {
      github = prs;
    },
    later: (ms: number) => {
      now += ms;
    },
    /** A turn ends, GitHub is asked at once, and again when its first moments are over. */
    turn: async () => {
      look.turnStarted("s1");
      look.turnEnded("s1");
      await look.look("s1");
      now += AFTER_TURN_MS;
      return look.look("s1");
    },
    task: () => store.tasks.get("s1")!,
    numbers: () => store.prs.of("s1").map((one) => one.number),
    close: () => {
      watch.stop();
      look.stop();
      store.close();
    },
  };
}

test("one worktree, a branch and a pull request after the other: the task has them all, and none merged first finishes it", async () => {
  const branches = ["alice/one", "alice/two", "alice/three"];
  for (const order of [
    [0, 1, 2],
    [2, 0, 1],
    [1, 2, 0],
  ]) {
    const s = setup(`order-${order.join("")}`);
    for (const branch of branches) s.work(branch);
    const state = new Map<number, PrInfo>(branches.map((headRef, i) => [i, pr(i + 1, "OPEN", { headRef })]));
    s.github([...state.values()]);
    await s.turn();
    assert.deepEqual(s.numbers(), [3, 2, 1]);
    assert.deepEqual([s.store.prs.badge("s1")?.number, s.store.prs.badge("s1")?.open], [3, { count: 3, tone: "open" }]);
    // The to-do its assistant left stands for as long as one waits.
    s.store.tasks.update("s1", { needsKind: "review", needsText: "Decide on the pull requests", markedBy: "session" });
    for (const [at, i] of order.entries()) {
      state.set(i, pr(i + 1, "MERGED", { headRef: branches[i]!, endedAt: Date.now() + at * 1000 }));
      s.github([...state.values()]);
      s.later(60_000);
      await s.look.look("s1");
      s.watch.sync();
      const open = 2 - at;
      assert.deepEqual([Boolean(s.task().doneAt), s.task().needsText], open ? [false, "Decide on the pull requests"] : [true, null], `${open} open`);
      assert.equal(s.store.prs.badge("s1")?.open?.count, open > 1 ? open : undefined);
    }
    assert.equal(s.task().doneNote, "PRs #1, #2, #3 merged");
    assert.deepEqual([s.store.prs.badge("s1")?.tone, s.store.prs.badge("s1")?.number], ["merged", order.at(-1)! + 1]);
    s.close();
  }
});

test("a turn that just ended finishes nothing until GitHub was asked again: it may have opened another", async () => {
  const s = setup("just-ended");
  s.work("alice/one");
  s.github([pr(1, "MERGED", { headRef: "alice/one" })]);
  await s.turn();
  s.running.add("s1");
  s.look.turnStarted("s1");
  s.work("alice/two");
  s.running.delete("s1");
  s.look.turnEnded("s1");
  s.watch.sync();
  assert.equal(s.task().doneAt, null, "nothing was asked since");
  // The look at the turn's end came too early to see the one it opened last.
  await s.look.look("s1");
  s.watch.sync();
  assert.equal(s.task().doneAt, null, "a look in its first moments is not enough");
  s.github([pr(1, "MERGED", { headRef: "alice/one" }), pr(2, "OPEN", { headRef: "alice/two" })]);
  s.later(AFTER_TURN_MS);
  await s.look.look("s1");
  s.watch.sync();
  assert.deepEqual([s.task().doneAt, s.numbers()], [null, [2, 1]]);
  s.close();
});

test("GitHub not answering finishes nothing and takes nothing off the list", async () => {
  const s = setup("no-answer");
  s.work("alice/one");
  s.github([pr(1, "OPEN", { headRef: "alice/one" })]);
  await s.turn();
  s.github(undefined);
  // Seen merged by what reads the open ones, after a turn whose look got no answer.
  assert.equal(await s.turn(), false);
  s.store.prs.seen(pr(1, "MERGED", { headRef: "alice/one" }));
  s.watch.sync();
  assert.deepEqual([s.task().doneAt, s.numbers()], [null, [1]]);
  s.github([pr(1, "MERGED", { headRef: "alice/one" })]);
  await s.look.look("s1");
  s.watch.sync();
  assert.ok(s.task().doneAt);
  s.close();
});

test("one that was the task's and cannot be read any more leaves it open; a page of a repository nobody here may read does not", async () => {
  const s = setup("unread");
  s.work("alice/one");
  s.store.tasks.update("s1", { resources: [{ kind: "pr", name: "theirs", link: address(8, "secret") }] });
  s.unreadable.push(address(8, "secret"));
  s.github([pr(1, "MERGED", { headRef: "alice/one" }), pr(2, "CLOSED", { headRef: "alice/one" })]);
  assert.equal(await s.turn(), true);
  assert.deepEqual(s.numbers(), [1, 2]);
  s.unreadable.push(address(2));
  assert.equal(await s.turn(), false);
  s.watch.sync();
  assert.equal(s.task().doneAt, null);
  s.close();
});

test("a closed one that was opened again is seen, also where another repository of the task has a branch of that name", async () => {
  const s = setup("again-open");
  s.work("alice/one");
  const other = { ...pr(2, "CLOSED"), url: address(2, "site"), headRef: "alice/one" };
  s.store.prs.record("s1", other, "chosen");
  s.github([pr(1, "MERGED", { headRef: "alice/one" })]);
  await s.look.look("s1");
  assert.ok(s.asked.at(-1)?.urls.includes(other.url));
  s.close();
});

test("some merged and the rest closed is over, and says so; all closed without a merge is not", async () => {
  const s = setup("closed");
  s.work("alice/one");
  s.work("alice/two");
  s.github([pr(1, "CLOSED", { headRef: "alice/one" }), pr(2, "CLOSED", { headRef: "alice/two" })]);
  await s.turn();
  s.watch.sync();
  assert.deepEqual([s.task().doneAt, s.store.prs.badge("s1")?.tone], [null, "closed"]);
  s.github([pr(1, "MERGED", { headRef: "alice/one" }), pr(2, "CLOSED", { headRef: "alice/two" })]);
  await s.turn();
  // Reopened on GitHub and merged: a look by branch sees it.
  s.watch.sync();
  assert.deepEqual([Boolean(s.task().doneAt), s.task().doneNote], [true, "PR #1 merged, #2 closed"]);
  assert.equal(s.store.prs.badge("s1")?.number, 1, "the merged one is shown, not the one closed after it");
  assert.equal(mergedNote("zh-CN", { merged: [1, 3], closed: [2] }), "PR #1、#3 已合并，#2 已关闭");
  s.close();
});

test("taken up again, by anyone and however it was finished, a task is not finished by what was merged before", async () => {
  const s = setup("again");
  s.work("alice/one");
  s.github([pr(1, "MERGED", { headRef: "alice/one" })]);
  await s.turn();
  s.watch.tasks.close("s1", "person");
  s.watch.tasks.reopen("s1");
  s.watch.sync();
  assert.equal(s.task().doneAt, null);
  s.work("alice/two");
  s.github([pr(1, "MERGED", { headRef: "alice/one" }), pr(2, "MERGED", { headRef: "alice/two" })]);
  await s.turn();
  s.watch.sync();
  assert.ok(s.task().doneAt, "another merge does");
  s.close();
});

test("a pull request is one task's: the one it was committed in, not one that names it; and a finished task's open one goes on elsewhere", async () => {
  const s = setup("owner");
  const other = join(s.root, "wt", "other");
  git(s.repo, "worktree", "add", "-q", "-b", "alice/other", other, "HEAD");
  s.add("s2", other, "alice/other");
  s.store.tasks.update("s2", { resources: [{ kind: "pr", name: "theirs", link: `${address(1)}/files` }] });
  s.work("alice/one");
  s.github([
    pr(1, "OPEN", { headRef: "alice/one" }),
    pr(5, "OPEN", { headRef: "alice/scripted" }),
    pr(6, "OPEN", { headRef: "bob/his", author: "bob" }),
    pr(7, "OPEN", { headRef: "alice/before", createdAt: 1 }),
  ]);
  // Named first, before the task whose work it is was looked at.
  await s.look.look("s2");
  assert.deepEqual(s.store.prs.of("s2").length, 1);
  await s.look.look("s1");
  assert.deepEqual([s.numbers(), s.store.prs.of("s2")], [[1], []]);
  await s.look.look("s2");
  assert.deepEqual([s.numbers(), s.store.prs.of("s2")], [[1], []]);
  // One opened by a script is known by its task naming it; someone else's, or one from before the task, is only a page of it.
  s.store.tasks.update("s2", { resources: [5, 6, 7].map((n) => ({ kind: "pr", name: `#${n}`, link: address(n) })) });
  await s.look.look("s2");
  assert.deepEqual(
    s.store.prs.of("s2").map((one) => one.number),
    [5],
  );
  // The first task is done, its pull request still open: whoever commits on the branch next has it.
  s.watch.tasks.close("s1", "person");
  s.store.prs.record("s2", pr(1, "OPEN", { headRef: "alice/one" }), "worked");
  assert.deepEqual([s.numbers(), s.store.prs.of("s2").length], [[], 2]);
  s.close();
});

test("a worktree the agent made beside its own counts, for what was committed there; one outside the session's folder does not", async () => {
  const s = setup("beside");
  const made = (dir: string, branch: string, commit: boolean) => {
    const path = join(s.root, dir);
    git(s.repo, "worktree", "add", "-q", "-b", branch, path, "HEAD");
    if (commit) git(path, "commit", "-q", "--allow-empty", "-m", branch);
    return path;
  };
  s.store.setSessionDir("s1", join(s.root, "wt"));
  const second = made("wt/second", "alice/two", true);
  git(second, "checkout", "-q", "-b", "alice/three");
  git(second, "commit", "-q", "--allow-empty", "-m", "three");
  made("wt/look", "bob/review", false);
  made("elsewhere", "alice/other", true);
  s.github(["alice/two", "alice/three", "bob/review", "alice/other"].map((headRef, i) => pr(i + 1, "OPEN", { headRef })));
  await s.turn();
  assert.deepEqual(s.numbers(), [2, 1]);
  s.close();
});

test("a branch's name used before the task began, and one only checked out to look at, bring no pull request to it", async () => {
  const s = setup("before");
  git(s.repo, "branch", "bob/review", "HEAD");
  s.work("alice/one");
  // Left on it: still only looked at.
  git(s.worktree, "checkout", "-q", "bob/review");
  s.github([pr(1, "MERGED", { headRef: "alice/one", createdAt: 1, endedAt: 2 }), pr(2, "OPEN", { headRef: "bob/review" })]);
  await s.turn();
  s.watch.sync();
  assert.deepEqual([s.numbers(), s.task().doneAt], [[], null]);
  s.close();
});

test("one that is on the task's list is read on when GitHub's clock is behind this one", async () => {
  const s = setup("clock");
  s.work("alice/one");
  s.github([pr(1, "OPEN", { headRef: "alice/one" })]);
  await s.turn();
  s.github([pr(1, "MERGED", { headRef: "alice/one", endedAt: 1 })]);
  s.later(DAY);
  await s.turn();
  assert.deepEqual(
    s.store.prs.of("s1").map((one) => one.state),
    ["MERGED"],
  );
  s.close();
});

test("the branches worked on, from what git keeps: committed on, started from a commit made there, renamed; none of a detached HEAD", async () => {
  const s = setup("reflog");
  s.work("alice/one");
  git(s.worktree, "checkout", "-q", "-b", "alice/copy");
  git(s.worktree, "checkout", "-q", "-b", "alice/draft");
  s.work("alice/draft");
  git(s.worktree, "branch", "-m", "alice/final");
  git(s.worktree, "checkout", "-q", "--detach");
  git(s.worktree, "commit", "-q", "--allow-empty", "-m", "nowhere");
  const { branches, current, left } = await workedBranches(s.worktree, "alice/one", "HEAD");
  assert.deepEqual([[...branches].sort(), current, left], [["alice/copy", "alice/final", "alice/one"], undefined, true]);
  // One brought up to date by a merge that only moved it forward was not worked on.
  assert.deepEqual([...branchesOf(["a1 checkout: moving from alice/one to bob/x", "b2 merge origin/bob/x: Fast-forward"], "alice/one").branches], []);
  s.close();
});

test("from one pull request per session to the list: what was finished stays so, nothing is finished by it, and a rollback finds its own", async () => {
  const s = setup("take-over");
  for (const id of ["s-done", "s-gone"]) s.add(id, join(s.root, id), id);
  s.watch.tasks.close("s-done", "person");
  s.store.setStatus("s-gone", "archived");
  s.work("alice/one");
  s.work("alice/two");
  s.close();
  // The database as the server before the list left it, which knew of one, merged.
  const kept = JSON.stringify({
    s1: { number: 1, url: address(1), state: "MERGED", draft: false, checks: "pass" },
    "s-done": { number: 8, url: address(8), state: "MERGED", draft: false },
    "s-gone": { number: 9, url: address(9), state: "OPEN", draft: false },
  });
  const db = new DatabaseSync(s.file);
  db.exec("DROP TABLE task_prs; DELETE FROM kv WHERE k = 'task-prs-since'");
  db.prepare("INSERT OR REPLACE INTO kv (k, v) VALUES ('pr-summaries', ?)").run(kept);
  // The task is older than the update, as its pull requests are.
  db.prepare("UPDATE conversations SET created_at = ?").run(Date.now() - 2 * DAY);
  const version = db.prepare("PRAGMA user_version").get();
  db.close();

  const before = Date.now() - DAY;
  const store = testStore(s.file);
  const watch = new TaskWatch(s.home, store, s.host as never, () => undefined);
  const look = s.looks(store);
  watch.prs = look;
  assert.deepEqual([store.prs.badge("s1")?.number, store.prs.badge("s1")?.checks, store.prs.badge("s-gone")], [1, "pass", undefined]);
  // The first look finds the other, merged before the update as well: all over, and yet no news.
  const first = pr(1, "MERGED", { headRef: "alice/one", endedAt: before });
  s.github([first, pr(2, "MERGED", { headRef: "alice/two", endedAt: before })]);
  assert.equal(await look.look("s1"), true);
  watch.sync();
  assert.deepEqual([store.prs.of("s1").length, store.tasks.get("s1")?.doneAt, Boolean(store.tasks.get("s-done")?.doneAt)], [2, null, true]);
  // One merged from now on is.
  s.github([first, pr(2, "MERGED", { headRef: "alice/two", endedAt: before }), pr(3, "MERGED", { headRef: "alice/one" })]);
  s.later(60_000);
  await look.look("s1");
  watch.sync();
  assert.ok(store.tasks.get("s1")?.doneAt);
  watch.stop();
  look.stop();
  store.close();

  // The server before it opens the same database and reads what it wrote; the list is there again after the next update.
  const back = new DatabaseSync(s.file);
  assert.deepEqual(back.prepare("PRAGMA user_version").get(), version);
  assert.equal((back.prepare("SELECT v FROM kv WHERE k = 'pr-summaries'").get() as { v: string }).v, kept);
  back.close();
  const again = testStore(s.file);
  assert.equal(again.prs.of("s1").length, 3);
  again.close();
});

test("one still open at the update and merged since finishes its task, though nobody saw it happen", async () => {
  const s = setup("take-over-open");
  s.work("alice/one");
  s.close();
  const db = new DatabaseSync(s.file);
  db.exec("DROP TABLE task_prs; DELETE FROM kv WHERE k = 'task-prs-since'");
  db.prepare("UPDATE conversations SET created_at = ?").run(Date.now() - DAY);
  db.prepare("INSERT OR REPLACE INTO kv (k, v) VALUES ('pr-summaries', ?)").run(
    JSON.stringify({ s1: { number: 1, url: address(1), state: "OPEN", draft: false } }),
  );
  db.close();
  const store = testStore(s.file);
  const watch = new TaskWatch(s.home, store, s.host as never, () => undefined);
  watch.prs = s.looks(store);
  s.github([pr(1, "MERGED", { headRef: "alice/one", endedAt: Date.now() - 60_000 })]);
  await watch.prs.look("s1");
  watch.sync();
  assert.ok(store.tasks.get("s1")?.doneAt);
  watch.stop();
  store.close();
});

test("local branches go with the folder only when a merged pull request holds all of them and none is open", async () => {
  const heads = (repo: string) => git(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads/alice").split("\n").filter(Boolean);
  const put = async (name: string, prs: (tips: string[]) => PrInfo[], after?: (s: ReturnType<typeof setup>) => void) => {
    const s = setup(name);
    const tips = ["alice/one", "alice/two", "alice/three"].map((branch) => s.work(branch));
    for (const one of prs(tips)) s.store.prs.record("s1", one, "worked");
    after?.(s);
    const { note, kept } = await archiveSession(fakeSessionCtx(s.home, s.store), "s1", { deleteBranch: true });
    const left = heads(s.repo);
    const gone = !existsSync(s.worktree);
    const on = s.store.conversation("s1")?.workspaces[0]?.branch;
    s.close();
    return { left, gone, kept, note, on };
  };
  const all = (tips: string[], last: "OPEN" | "MERGED" | "CLOSED" = "MERGED") =>
    ["alice/one", "alice/two", "alice/three"].map((headRef, i) => pr(i + 1, i === 2 ? last : "MERGED", { headRef, headSha: tips[i]! }));

  // The worktree was left on the third branch: it is the task's all the same.
  const merged = await put("put-away", all);
  assert.deepEqual([merged.left, merged.gone, merged.kept, merged.on], [[], true, false, "alice/three"], merged.note);
  // One waits to be merged: no branch goes, not even those that were.
  const open = await put("put-away-open", (tips) => all(tips, "OPEN"));
  assert.deepEqual([open.left.length, open.gone], [3, true], open.note);
  // A commit nobody pushed, on a branch whose pull request was merged before it.
  const unpushed = await put("put-away-unpushed", all, (s) => {
    git(s.worktree, "checkout", "-q", "alice/two");
    git(s.worktree, "commit", "-q", "--allow-empty", "-m", "after the merge");
    git(s.worktree, "checkout", "-q", "alice/three");
  });
  assert.deepEqual(unpushed.left, ["alice/two"], unpushed.note);
  // The same on the branch the folder is on.
  const onIt = await put("put-away-on-it", all, (s) => void git(s.worktree, "commit", "-q", "--allow-empty", "-m", "after the merge"));
  assert.deepEqual(onIt.left, ["alice/three"], onIt.note);
  // Pushed: git takes it as merged then (`git branch -d`), yet no pull request holds it.
  const pushed = await put("put-away-pushed", all, (s) => {
    git(s.worktree, "commit", "-q", "--allow-empty", "-m", "after the merge");
    git(s.worktree, "update-ref", "refs/remotes/upstream/alice/three", "HEAD");
    git(s.worktree, "branch", "-q", "--set-upstream-to", "upstream/alice/three");
  });
  assert.deepEqual(pushed.left, ["alice/three"], pushed.note);
  // Left on a branch that is not its own: neither the folder nor that branch is its to put away.
  const elsewhere = await put("put-away-elsewhere", all, (s) => {
    git(s.repo, "branch", "alice/not-its", "HEAD");
    git(s.worktree, "checkout", "-q", "alice/not-its");
  });
  assert.deepEqual([elsewhere.left.includes("alice/not-its"), elsewhere.gone, elsewhere.on], [true, false, "alice/one"], elsewhere.note);
  // Closed without a merge: its commits are nowhere else.
  const closed = await put("put-away-closed", (tips) => all(tips, "CLOSED"));
  assert.deepEqual(closed.left, ["alice/three"], closed.note);
  // Commits on no branch are only in the folder.
  const detached = await put("put-away-detached", all, (s) => {
    git(s.worktree, "checkout", "-q", "--detach");
    git(s.worktree, "commit", "-q", "--allow-empty", "-m", "nowhere");
  });
  assert.deepEqual([detached.gone, detached.kept, detached.left.length], [false, true, 3], detached.note);
});

test("a folder put away on another branch than it was made on comes back on that one", async () => {
  const s = setup("back");
  s.work("alice/one");
  const tip = s.work("alice/two");
  const jobs: Promise<unknown>[] = [];
  const ctx = { ...fakeSessionCtx(s.home, s.store), trackJob: (job: Promise<void>) => void jobs.push(job) };
  await archiveSession(ctx, "s1");
  assert.equal(existsSync(s.worktree), false);
  assert.equal(s.store.conversation("s1")?.workspaces[0]?.branch, "alice/two");
  assert.equal(git(s.repo, "rev-parse", "alice/two"), tip);
  assert.equal(reviveSession(ctx, "s1"), undefined);
  await Promise.all(jobs);
  s.close();
});

test("GitHub is asked for branches of several repositories and for named ones at once; a part it did not answer is no answer", async () => {
  const root = realpathSync(scratch("task-prs-gh"));
  const bin = join(root, "bin");
  mkdirSync(bin);
  const repo = join(root, "app");
  execFileSync("git", ["init", "-q", repo]);
  git(repo, "remote", "add", "origin", "git@github.com:alice/app.git");
  git(repo, "remote", "add", "upstream", "https://github.com/acme/app.git");
  const gh = (script: string) => {
    writeFileSync(join(bin, "gh"), `#!/bin/sh\nprintf '%s\\n' "$@" > "${root}/asked"\n${script}\n`);
    chmodSync(join(bin, "gh"), 0o755);
  };
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
  const node = (number: number, owner: string, extra: object = {}) => ({
    ...{ number, url: address(number), title: "x", state: "OPEN", isDraft: false, headRefName: "alice/one", headRepositoryOwner: { login: owner } },
    ...{ createdAt: "2026-12-01T00:00:00Z", mergedAt: null, closedAt: null, comments: { totalCount: 2 }, author: { login: "alice", __typename: "User" } },
    commits: {
      nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [{ __typename: "CheckRun", name: "ci", status: "COMPLETED", conclusion: "FAILURE" }] } } } }],
    },
    ...extra,
  });
  const data = (answer: object) => `cat <<'JSON'\n${JSON.stringify(answer)}\nJSON`;
  const question: PrQuestion = { branches: [{ cwd: repo, base: "upstream/main", names: ["alice/one"] }], urls: [address(9, "lib")] };
  const viewer = { login: "alice" };
  const a0 = { pullRequests: { nodes: [node(3, "alice", { state: "MERGED", mergedAt: "2026-12-02T00:00:00Z" }), node(4, "bob")] } };

  gh(data({ data: { viewer, a0, a1: { pullRequest: node(9, "alice") } } }));
  const found = await lookUpPrs(question, env);
  assert.deepEqual(
    found?.ofBranches.map((one) => [one.number, one.state, one.endedAt, one.commentCount, one.checks?.failed]),
    [[3, "MERGED", Date.parse("2026-12-02T00:00:00Z"), 2, 1]],
    "another account's branch of the same name is not this one",
  );
  assert.deepEqual([found?.named.map((one) => one.number), found?.viewer], [[9], "alice"]);
  // Who may merge is of each repository, and not said is not a no.
  gh(data({ data: { viewer, a0: { ...a0, viewerPermission: "WRITE" }, a1: { viewerPermission: "READ", pullRequest: node(9, "alice") } } }));
  const may = await lookUpPrs(question, env);
  assert.deepEqual([found?.named[0]?.viewerCanMerge, may?.ofBranches[0]?.viewerCanMerge, may?.named[0]?.viewerCanMerge], [undefined, true, false]);
  const args = readFileSync(join(root, "asked"), "utf8");
  assert.match(args, /owner0=acme\n/);
  assert.match(args, /number1=9\n/);

  // One named is gone: that is an answer. A repository that may not be read is none, and of a branch's it is no answer at all.
  gh(`${data({ data: { viewer, a0, a1: { pullRequest: null } }, errors: [{ type: "NOT_FOUND", path: ["a1", "pullRequest"] }] })}\nexit 1`);
  assert.deepEqual((await lookUpPrs(question, env))?.named, []);
  gh(
    `${data({
      data: { viewer, a0: null, a1: { pullRequest: null } },
      errors: [
        { type: "NOT_FOUND", path: ["a0"] },
        { type: "NOT_FOUND", path: ["a1"] },
      ],
    })}\nexit 1`,
  );
  assert.equal(await lookUpPrs(question, env), undefined);
  gh(`${data({ data: { viewer, a0, a1: null }, errors: [{ type: "NOT_FOUND", path: ["a1"] }] })}\nexit 1`);
  assert.deepEqual((await lookUpPrs(question, env))?.unread, [address(9, "lib")]);
  // A token that may read the repository and not its pull requests.
  gh(`${data({ data: { viewer, a0, a1: { pullRequest: null } }, errors: [{ type: "FORBIDDEN", path: ["a1", "pullRequest"] }] })}\nexit 1`);
  assert.deepEqual((await lookUpPrs(question, env))?.unread, [address(9, "lib")]);
  // One on a server of one's own is asked for by itself, and said when it could not be.
  const own = "https://git.example.com/acme/lib/pull/3";
  gh(`[ "$1" = pr ] && exit 1\n${data({ data: { viewer, a0 } })}`);
  assert.deepEqual((await lookUpPrs({ ...question, urls: [own] }, env))?.unread, [own]);
  gh(`${data({ data: { viewer, a0, a1: { pullRequest: null } }, errors: [{ type: "SERVICE_UNAVAILABLE", path: ["a1", "pullRequest"] }] })}\nexit 1`);
  assert.equal(await lookUpPrs(question, env), undefined);
  // Not signed in; no `gh` at all.
  gh('echo "To get started with GitHub CLI, please run: gh auth login" >&2\nexit 4');
  assert.equal(await lookUpPrs(question, env), undefined);
  assert.equal(await lookUpPrs(question, { ...process.env, PATH: join(root, "nothing") }), undefined);
});

test("a merge GitHub refuses says why in words for a person; what nobody foresaw keeps its own", async () => {
  const root = scratch("task-prs-refused");
  const raw = JSON.stringify({ number: 2, url: address(2), title: "x", state: "OPEN", isDraft: false, baseRefName: "main", headRefName: "alice/two" });
  const env = { ...process.env, PATH: `${root}:${process.env.PATH}` };
  const refused = async (said: string) => {
    writeFileSync(join(root, "gh"), `#!/bin/sh\n[ "$2" = merge ] && echo '${said}' >&2 && exit 1\necho '${raw}'\n`);
    chmodSync(join(root, "gh"), 0o755);
    const reason = await mergeSessionPr(root, { url: address(2) }, "squash", true, env).catch((error: unknown) => error);
    return errorText(reason, "en");
  };
  const unmergeable = "X Pull request acme/app#2 is not mergeable: ";
  assert.match(await refused(`${unmergeable}the base branch policy prohibits the merge.`), /^Repository rules/);
  assert.match(await refused(`${unmergeable}the head branch is not up to date with the base branch.`), /^This branch is behind main/);
  assert.match(await refused(`${unmergeable}the merge commit cannot be cleanly created.`), /^This PR has conflicts with main/);
  assert.match(
    await refused("GraphQL: alice does not have the correct permissions to execute `MergePullRequest` (mergePullRequest)"),
    /^You don’t have permission/,
  );
  assert.match(await refused("GraphQL: Squash merges are not allowed on this repository."), /Squash merges are not allowed/);
});

test("merging names the pull request, and only one of the task's own", async () => {
  const s = setup("merge");
  const bin = join(s.root, "bin");
  mkdirSync(bin);
  const raw = (state: string) => JSON.stringify({ number: 2, url: address(2), title: "x", state, isDraft: false, headRefName: "alice/two" });
  writeFileSync(
    join(bin, "gh"),
    `#!/bin/sh\necho "$@" >> "${s.root}/calls"\n[ "$2" = merge ] && touch "${s.root}/merged" && exit 0\n[ -e "${s.root}/merged" ] && echo '${raw("MERGED")}' || echo '${raw("OPEN")}'\n`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  s.store.prs.record("s1", pr(1, "OPEN", { headRef: "alice/one" }), "worked");
  s.store.prs.record("s1", pr(2, "OPEN", { headRef: "alice/two" }), "worked");
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try {
    const ctx = { home: s.home, store: s.store } as unknown as GookoRequestContext;
    const merge = async (url: string) =>
      answer(sessionAnswers, ctx, "sessions.pr.merge", { params: { id: "s1", pr: url }, key: "k", client: { userId: TEST_USER } as never });
    await assert.rejects(merge(address(77)), /doesn’t belong to this task/);
    assert.equal(existsSync(join(s.root, "calls")), false);
    await merge(address(2));
    assert.match(readFileSync(join(s.root, "calls"), "utf8"), /pr merge 2 --squash --repo acme\/app/);
    assert.deepEqual(
      s.store.prs.of("s1").map((one) => [one.number, one.state]),
      [
        [1, "OPEN"],
        [2, "MERGED"],
      ],
    );
  } finally {
    process.env.PATH = path;
    s.close();
  }
});
