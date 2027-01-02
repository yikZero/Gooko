// Whose a task is once its session stopped: the assistant's that handed it out until it has looked, then its person's
// (src/tasks/hand-backs.ts), with the checks of its pull request told together with the result
// (src/sessions/checks-watch.ts). Over a real store, notes and task list; GitHub and the agents are the test's.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { NotesBackgroundSource } from "../src/background/notes-source.ts";
import type { CommandActor, ConversationHost, SettledRun } from "../src/conversations.ts";
import { HandBackFlow } from "../src/gooko/hand-back-flow.ts";
import { ensurePersonGooko } from "../src/gooko/person.ts";
import { reportSessionSettlement, type SettlementReportDeps } from "../src/gooko/settled.ts";
import { judgeChecks, type PrCheck, type PrChecksRead } from "../src/projects/pr-checks.ts";
import type { PushNotifyEvent } from "../src/push/routing.ts";
import { noteClientLanguage } from "../src/reply-language.ts";
import { loadFollowState, writeFollowState } from "../src/sessions/pr-follow-state.ts";
import { HOLD_MS, LATE_MS, LIMIT_MS } from "../src/tasks/hand-backs.ts";
import { TaskWatch } from "../src/tasks/watch.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore } from "./helpers.ts";

const MIN = 60_000;
const check = (job: string, result: string, extra: Partial<PrCheck> = {}): PrCheck => ({
  name: `ci / ${job}`,
  job,
  result,
  url: `https://ci/${job}`,
  at: 1,
  required: false,
  ...extra,
});
const urlOf = (number: number) => `https://github.com/acme/app/pull/${number}`;
const ghPr = (number: number, over: Partial<PrChecksRead> = {}): PrChecksRead => ({
  url: urlOf(number),
  number,
  state: "OPEN",
  draft: false,
  head: "aaa",
  mergeable: "MERGEABLE",
  needs: ["test"],
  checks: [],
  ...over,
});

function setup(t: TestContext, name: string) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-14T02:00:00Z") });
  const root = scratch(name);
  const home = testHome(root);
  const store = testStore(join(root, "app.sqlite"));
  const running = new Set<string>();
  const host = {
    listChanged: () => undefined,
    isRunning: (id: string) => running.has(id),
    conversationInfo: (id: string) => ({ pr: store.prs.badge(id) }),
    watchList: () => () => undefined,
    lastClient: () => undefined,
  } as unknown as ConversationHost;
  ensurePersonGooko(home, store, host, TEST_USER);
  store.setTitle(TEST_MAIN, "Moko");
  noteClientLanguage(store, TEST_USER, "zh-CN");
  const sent: PushNotifyEvent[] = [];
  const open = () => {
    const watch = new TaskWatch(home, store, host, (event) => sent.push(event));
    const source = new NotesBackgroundSource({
      store,
      isRunning: host.isRunning,
      waitingForBatch: () => false,
      held: (id) => flow.held(id),
      onBeforeClaim: () => undefined,
      onNotesDelivered: () => undefined,
      debounceMs: 0,
    });
    const noteTo = (to: string, subject: string, text: string, options: { wake?: boolean; priority?: "action" | "info"; details?: never }) => {
      store.addNote(to, text, subject, options.priority ?? "info", options.details);
      if (options.wake) source.noteArrived(to);
    };
    const flow = new HandBackFlow({
      ...{ home, store, tasks: watch, draining: () => false, noteTo },
      look: {
        look: async () => true,
        // The list of a task's pull requests is whole only some time after its turn.
        surely: async () => {
          whole = true;
        },
      },
      follower: {
        takeUp: async (id) => {
          if (!follows) return;
          for (const { url } of store.prs.of(id)) {
            const state = loadFollowState(store, id);
            if (!state.on) writeFollowState(store, id, { ...state, on: true, approved: [url], prs: { [url]: { ids: [], head: "aaa" } } });
          }
        },
      },
      fetch: async (urls) => {
        await slow;
        const found = (url: string) => (answers ? github.get(url) : undefined);
        return new Map(urls.flatMap((url) => (found(url) ? [[url, found(url)!] as const] : [])));
      },
      wake: (assistant) => source.noteArrived(assistant),
    });
    const answered = { sure: () => whole, want: () => undefined, turnStarted: () => undefined, look: async () => true };
    watch.prs = answered;
    return { watch, source, flow, noteTo };
  };
  const github = new Map<string, PrChecksRead>();
  let answers = true;
  let slow: Promise<void> | undefined;
  let whole = true;
  let follows = false;
  let live = open();
  t.after(() => {
    live.watch.stop();
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  let n = 0;
  const entry = (message: Record<string, unknown>) => ({ id: `e${++n}`, type: "message", message });
  const deps = (): SettlementReportDeps => ({
    ...{ home, store, consecutiveErrorWakes: errors, noteTo: live.noteTo as SettlementReportDeps["noteTo"] },
    hasOtherActiveFollowUp: () => false,
    waitForBatch: () => undefined,
    awaitsJob: () => false,
    handBacks: live.flow,
    wakeOwnerIfUnblocked: () => undefined,
  });
  const errors = new Map<string, number>();
  const run = (fromSeq: number, actor: CommandActor, over: Partial<SettledRun> = {}) => ({ fromSeq, aborted: false, actors: [actor], ...over }) as SettledRun;
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const look = () => live.watch.sync();
  const list = (id: string, now: boolean) => {
    if (now) running.add(id);
    else running.delete(id);
    live.watch.listChanged([{ id, kind: id.startsWith("s") ? "session" : "main", running: now }]);
  };
  return {
    ...{ store, sent, github, look },
    /** A session of Moko's, or its person's own, on a branch. */
    session: (id: string, origin: "gooko" | "owner" = "gooko") => {
      const workspaces = [{ name: "app", path: join(root, id), repo: root, branch: id, worktree: true, git: true }];
      const row = { id, kind: "session" as const, cwd: root, title: id, userId: TEST_USER, ownerConversation: TEST_MAIN, origin };
      store.upsertConversation({ ...row, followUp: origin === "gooko", workspaces: workspaces as never });
      look();
      return id;
    },
    pr: (id: string, number: number, over: Partial<PrChecksRead> = {}) => {
      github.set(urlOf(number), ghPr(number, over));
      store.prs.record(id, { number, url: urlOf(number), state: "OPEN", draft: false, headSha: over.head ?? "aaa" }, "worked");
    },
    /** A whole turn of a session, ending on a to-do, or in an error. */
    works: async (id: string, end: { todo?: string; error?: string; ready?: string; by?: CommandActor } = {}) => {
      // Handed out again each time, unless its person wrote.
      if (!end.by) store.setFollowUp(id, true);
      list(id, true);
      look();
      const fromSeq = store.lastSeq(id);
      const wrapped = end.todo ? [{ type: "toolCall", id: "w", name: "wrap_up", arguments: { todo: end.todo } }] : [];
      const failed = end.error ? { stopReason: "error", errorMessage: end.error } : {};
      store.appendEntries(id, [
        entry({ role: "user", content: [{ type: "text", text: "go" }] }),
        entry({ role: "assistant", content: [{ type: "text", text: "Done." }, ...wrapped], ...failed }),
      ]);
      if (end.ready) live.watch.tasks.update(id, { proposedDone: true, doneNote: end.ready }, "session");
      running.delete(id);
      const ended = run(fromSeq, end.by ?? { kind: "assistant", conversationId: TEST_MAIN });
      live.watch.settled(id, ended);
      live.flow.sessionEnded(id);
      reportSessionSettlement(deps(), store.conversation(id)!, ended, { intentionalAbort: false });
      list(id, false);
      look();
      await settle();
      look();
    },
    /** Whether Moko is woken now, and for what: what its turn begins with. */
    woken: (): string | undefined => {
      if (running.has(TEST_MAIN) || !live.source.pending(TEST_MAIN)) return undefined;
      const claim = live.source.claim(TEST_MAIN);
      if (!claim) return undefined;
      live.source.delivered(TEST_MAIN, claim.ids);
      list(TEST_MAIN, true);
      look();
      return claim.content;
    },
    /** Its turn ends. */
    ends: async (over: Partial<SettledRun> = {}, byPerson = false) => {
      running.delete(TEST_MAIN);
      look();
      const before = taskPlaces();
      await live.flow.assistantEnded(store.conversation(TEST_MAIN)!, run(store.lastSeq(TEST_MAIN), { kind: "system" } as CommandActor, over), byPerson);
      look();
      return before;
    },
    writes: (id: string, marks: Parameters<TaskWatch["tasks"]["update"]>[1]) => live.watch.tasks.update(id, marks),
    later: async (ms: number) => {
      for (let left = ms; left > 0; left -= MIN) {
        t.mock.timers.tick(Math.min(left, MIN));
        await live.flow.tick();
      }
      look();
    },
    restart: () => {
      live.watch.stop();
      live = open();
      running.clear();
      live.source.noteArrived(TEST_MAIN);
    },
    personWrites: (id: string) => list(id, true),
    stops: (id: string) => {
      list(id, false);
      look();
    },
    fixes: (id: string, taken = true) => live.flow.fixes(id, taken),
    offline: (is: boolean) => {
      answers = !is;
    },
    notWhole: () => {
      whole = false;
    },
    followsAll: () => {
      follows = true;
    },
    /** Its turn is over, and the next one runs before GitHub answered for it: that comes with the call of what this returns. */
    endsSlowly: (over: Partial<SettledRun> = {}) => {
      const github = Promise.withResolvers<void>();
      slow = github.promise;
      running.delete(TEST_MAIN);
      look();
      const ended = live.flow.assistantEnded(store.conversation(TEST_MAIN)!, run(store.lastSeq(TEST_MAIN), { kind: "system" } as CommandActor, over), false);
      slow = undefined;
      return async () => {
        github.resolve();
        await ended;
        look();
      };
    },
    park: (id: string, ms: number) => live.watch.tasks.park(id, Date.now() + ms),
    gone: () => store.setStatus(TEST_MAIN, "archived"),
    at: (id: string) => placeOf(id),
  };
  function placeOf(id: string): string {
    const { attention, reason, activity, line, mark } = live.watch.tasks.get(id)!.status;
    const what = activity ?? line ?? reason;
    return `${attention}: ${what}${mark === "running" ? " (turns)" : ""}`;
  }
  function taskPlaces(): Record<string, string> {
    return Object.fromEntries(live.watch.tasks.list(TEST_USER).map((task) => [task.id, placeOf(task.id)]));
  }
}

const WITH_MOKO = "running: handing_back";
const CHECKS = "quiet: checks";

test("which checks count: the ones the repository needs, there yet or not; one that failed is a result at once", () => {
  const judge = (over: Partial<PrChecksRead>, ignored: string[] = []) => judgeChecks(ghPr(7, over), ignored);
  // The required one starts after the others: that it is not there yet is not "nothing to wait for".
  assert.deepEqual([judge({ checks: [check("lint", "SUCCESS")] }).verdict, judge({ checks: [check("lint", "SUCCESS")] }).pending], ["pending", ["test"]]);
  const passed = judge({ checks: [check("test", "SUCCESS"), check("ios", "PENDING"), check("docs", "FAILURE")] });
  assert.deepEqual([passed.verdict, passed.optionalPending, passed.optionalFailed], ["pass", ["ios"], ["docs"]]);
  const failed = judge({ needs: ["lint", "test"], checks: [check("lint", "FAILURE"), check("test", "PENDING")] });
  assert.deepEqual([failed.verdict, failed.failed], ["fail", [{ name: "lint", url: "https://ci/lint" }]]);
  // Said only by the check itself.
  assert.equal(judge({ needs: [], checks: [check("test", "FAILURE", { required: true }), check("docs", "SUCCESS")] }).verdict, "fail");
  // None is required: all of them, but the project's process gates.
  assert.equal(judge({ needs: [], checks: [check("lint", "SUCCESS"), check("docs", "PENDING")] }).verdict, "pending");
  assert.equal(judge({ needs: [], checks: [check("lint", "SUCCESS"), check("label", "FAILURE")] }, ["label"]).verdict, "pass");
  assert.equal(judge({ needs: [] }).verdict, "none");
  // GitHub starts no checks on a conflict: waiting for them would never end.
  assert.equal(judge({ mergeable: "CONFLICTING" }).verdict, "conflict");
  // Run again: the newest run counts.
  assert.equal(judge({ checks: [check("test", "FAILURE"), check("test", "SUCCESS", { at: 2 })] }).verdict, "pass");
});

test("a result goes to its assistant first: its person hears nothing until that has looked, then once", async (t) => {
  const h = setup(t, "hand-back-plain");
  const id = h.session("s1");
  await h.works(id, { todo: "决定是否合并" });
  assert.equal(h.at(id), WITH_MOKO, "not their turn, and nobody is at work yet");
  assert.match(h.woken() ?? "", /Session "s1"/);
  assert.equal(h.at(id), `${WITH_MOKO} (turns)`);
  await h.ends();
  // Nothing was written on it: what its session left to do is its person's now.
  assert.equal(h.at(id), "yours: 决定是否合并");
  assert.equal(h.sent.length, 0, "the assistant's reply told them");

  // What the assistant writes is what stands.
  const other = h.session("s2");
  await h.works(other, { todo: "看一下" });
  h.woken();
  h.writes(other, { waitingOn: "等 Dana 回复" });
  assert.equal(h.at(other), "quiet: 等 Dana 回复");
  h.writes(other, { needsKind: "review", needsText: "选一个方案" });
  await h.ends();
  assert.deepEqual([h.at(other), h.sent.length], ["yours: 选一个方案", 0]);
  // Its person talks to it: from there it is theirs, and told as ever.
  await h.works(other, { todo: "看新方案", by: { kind: "owner" } });
  assert.deepEqual([h.at(other), h.sent.map((event) => event.body)], ["yours: 看新方案", ["等你查看：看新方案"]]);
});

test("its person writes in the session while the assistant looks: it is theirs, whatever that turn comes to", async (t) => {
  const h = setup(t, "hand-back-taken");
  const id = h.session("s1");
  await h.works(id, { todo: "看一下" });
  h.woken();
  h.personWrites(id);
  assert.equal(h.at(id), "running: running (turns)");
  await h.ends({ exited: true });
  await h.works(id, { todo: "看改后的", by: { kind: "owner" } });
  await h.later(LIMIT_MS);
  assert.deepEqual([h.at(id), h.sent.length], ["yours: 看改后的", 1]);
});

test("a run that failed is its assistant's too, but for a login that is over and one that keeps failing", async (t) => {
  const h = setup(t, "hand-back-errors");
  const id = h.session("s1");
  await h.works(id, { error: "overloaded" });
  assert.deepEqual([h.at(id), h.sent.length], [WITH_MOKO, 0]);
  h.woken();
  await h.ends();
  assert.deepEqual([h.at(id), h.sent.length], ["blocked: overloaded", 0]);
  for (let again = 0; again < 2; again += 1) {
    await h.works(id, { error: "overloaded" });
    if (!again) h.woken();
    if (!again) await h.ends();
  }
  assert.deepEqual([h.at(id), h.sent.length], ["blocked: overloaded", 1], "its assistant is not woken any more");

  const login = h.session("s2");
  await h.works(login, { error: "OAuth refresh failed for anthropic: invalid_grant" });
  assert.deepEqual([h.at(login).startsWith("blocked"), h.sent.length, h.woken()], [true, 2, undefined]);
});

test("an assistant that never looks, or whose turn breaks off, leaves no task behind", async (t) => {
  const h = setup(t, "hand-back-lost");
  const [never, broke, stopped, bare] = ["s1", "s2", "s3", "s4"].map((id) => h.session(id)) as [string, string, string, string];
  await h.works(never, { todo: "看 1" });
  await h.later(LIMIT_MS - MIN);
  assert.deepEqual([h.at(never), h.sent.length], [WITH_MOKO, 0]);
  await h.later(MIN);
  assert.deepEqual([h.at(never), h.sent.map((event) => event.body)], ["yours: 看 1", ["等你查看：看 1"]]);

  await h.works(broke, { todo: "看 2" });
  h.woken();
  // A slow look is not cut short.
  await h.later(LIMIT_MS + 5 * MIN);
  assert.equal(h.at(broke), `${WITH_MOKO} (turns)`);
  await h.ends({ exited: true });
  assert.deepEqual([h.at(broke), h.sent.length], ["yours: 看 2", 2]);

  // Its person stopped it: they know.
  await h.works(stopped, { todo: "看 3" });
  h.woken();
  await h.ends({ aborted: true }, true);
  assert.deepEqual([h.at(stopped), h.sent.length], ["yours: 看 3", 2]);

  // Its session left nothing to do: that nobody looked has to say so itself.
  await h.works(bare);
  await h.later(LIMIT_MS);
  assert.deepEqual([h.at(bare), h.sent.at(-1)?.body], ["yours: 「Moko」没有看完结果", "等你查看：「Moko」没有看完结果"]);
});

test("a result waits for its pull request's checks, and both wake the assistant once", async (t) => {
  const h = setup(t, "hand-back-checks");
  const id = h.session("s1");
  h.pr(id, 7, { checks: [check("test", "PENDING")] });
  await h.works(id, { todo: "决定是否合并" });
  assert.deepEqual([h.at(id), h.woken()], [CHECKS, undefined]);
  // Another task's result wakes it meanwhile; this one still waits.
  const other = h.session("s2");
  await h.works(other, { todo: "看别的" });
  const first = h.woken() ?? "";
  assert.match(first, /s2/);
  assert.doesNotMatch(first, /s1/);
  await h.ends();
  assert.equal(h.at(id), CHECKS, "the end of that turn says nothing of a result it was not given");

  h.pr(id, 7, { checks: [check("test", "FAILURE"), check("docs", "PENDING")] });
  await h.later(MIN);
  assert.equal(h.at(id), WITH_MOKO);
  assert.match(h.woken() ?? "", /Session "s1"[\s\S]*required checks failed: test \(https:\/\/ci\/test\)\.[\s\S]*still running: docs/);
  await h.ends();
  // Nobody is told again of the same result; its person sees what failed, without a sound.
  await h.later(5 * MIN);
  assert.deepEqual([h.woken(), h.at(id), h.sent.length], [undefined, "yours: 检查失败：test", 0]);
});

test("checks that take longer than the wait: the assistant gets the result without them, and is woken for them after", async (t) => {
  const h = setup(t, "hand-back-slow-checks");
  const id = h.session("s1");
  h.pr(id, 7, { checks: [check("test", "PENDING")] });
  await h.works(id, { todo: "决定是否合并" });
  await h.later(HOLD_MS);
  assert.match(h.woken() ?? "", /still running: test\. You are woken with their result/);
  h.writes(id, { waitingOn: "等 CI" });
  await h.ends();
  assert.equal(h.at(id), CHECKS);
  // A new commit, and a restart in between.
  h.pr(id, 7, { head: "bbb", checks: [] });
  await h.later(MIN);
  h.restart();
  await h.later(MIN);
  assert.deepEqual([h.at(id), h.woken()], [CHECKS, undefined]);
  h.pr(id, 7, { head: "bbb", checks: [check("test", "SUCCESS")] });
  await h.later(MIN);
  assert.match(h.woken() ?? "", /required checks passed/);
  // It says nothing this time: what it wrote while they ran is over, and the session's to-do stands.
  await h.ends();
  assert.equal(h.at(id), "yours: 决定是否合并");
  h.restart();
  await h.later(5 * MIN);
  assert.equal(h.woken(), undefined, "told once, also after a restart");

  // Ones that never end are told of as that, and a conflict, which keeps them from starting, at once.
  const stuck = h.session("s2");
  h.pr(stuck, 8, { checks: [check("test", "PENDING")] });
  await h.works(stuck, { todo: "看 8" });
  await h.later(HOLD_MS);
  h.woken();
  await h.ends();
  await h.later(LATE_MS);
  assert.match(h.woken() ?? "", /no result of its required checks for an hour/);
  await h.ends();
  assert.equal(h.at(stuck), "yours: 看 8");
  const conflict = h.session("s3");
  h.pr(conflict, 9, { mergeable: "CONFLICTING" });
  await h.works(conflict, { todo: "看 9" });
  assert.match(h.woken() ?? "", /conflicts with its base branch/);
});

test("the assistant merges in the same turn: the task is done, never first its person's", async (t) => {
  const h = setup(t, "hand-back-merge");
  const id = h.session("s1");
  h.pr(id, 7, { checks: [check("test", "SUCCESS")] });
  await h.works(id, { todo: "决定是否合并" });
  assert.match(h.woken() ?? "", /checks passed/);
  h.notWhole();
  h.github.set(urlOf(7), ghPr(7, { state: "MERGED", endedAt: Date.now() + 1 }));
  const meanwhile = await h.ends();
  assert.deepEqual([meanwhile[id], h.at(id), h.sent.length], [WITH_MOKO, "done: PR #7 已合并", 0]);
});

test("a pull request of its person's own: what failed is on their list without a sound, what passed changes only the row", async (t) => {
  const h = setup(t, "hand-back-own");
  const id = h.session("s1", "owner");
  h.pr(id, 7, { checks: [check("test", "PENDING"), check("docs", "PENDING")] });
  await h.works(id, { by: { kind: "owner" } });
  await h.later(MIN);
  h.store.setUnread(id, false);
  assert.equal(h.at(id), CHECKS);
  h.pr(id, 7, { checks: [check("test", "FAILURE")] });
  await h.later(MIN);
  assert.deepEqual([h.at(id), h.woken(), h.sent], ["yours: 检查失败：test", undefined, []]);
  h.pr(id, 7, { head: "bbb", checks: [check("test", "SUCCESS"), check("docs", "PENDING")] });
  await h.later(MIN);
  assert.deepEqual([h.at(id), h.woken(), h.sent], ["quiet: pr", undefined, []]);
});

test("a failure its session is about to fix is on the row meanwhile, and on its person's list when that never comes", async (t) => {
  const h = setup(t, "hand-back-never-fixed");
  const id = h.session("s1", "owner");
  h.pr(id, 7, { checks: [check("test", "FAILURE")] });
  writeFollowState(h.store, id, { ...loadFollowState(h.store, id), on: true, approved: [urlOf(7)], prs: { [urlOf(7)]: { ids: [], head: "aaa" } } });
  await h.works(id, { by: { kind: "owner" } });
  await h.later(MIN);
  h.store.setUnread(id, false);
  assert.equal(h.at(id), "quiet: 检查失败：test");
  await h.later(LATE_MS);
  assert.deepEqual([h.at(id), h.sent], ["yours: 检查失败：test", []]);
  // A conflict keeps it from merging too, and no check says so.
  const other = h.session("s2", "owner");
  h.pr(other, 8, { mergeable: "CONFLICTING" });
  await h.works(other, { by: { kind: "owner" } });
  await h.later(3 * MIN);
  h.store.setUnread(other, false);
  assert.deepEqual([h.at(other), h.sent], ["yours: PR #8 有冲突", []]);
});

test("a failure on a followed pull request is its session's: the assistant hears once that is done with it", async (t) => {
  const h = setup(t, "hand-back-followed");
  const id = h.session("s1");
  h.pr(id, 7, { checks: [check("test", "PENDING")] });
  writeFollowState(h.store, id, { ...loadFollowState(h.store, id), on: true, approved: [urlOf(7)], prs: { [urlOf(7)]: { ids: [], head: "aaa" } } });
  await h.works(id, { todo: "决定是否合并" });
  h.pr(id, 7, { checks: [check("test", "FAILURE")] });
  await h.later(2 * MIN);
  assert.equal(h.woken(), undefined, "one result wakes one of them");
  // The session is woken for it, fixes it and pushes.
  h.fixes(id);
  h.pr(id, 7, { head: "bbb", checks: [check("test", "PENDING")] });
  await h.works(id, { todo: "修好了，决定是否合并", by: { kind: "system", ownerConversation: TEST_MAIN } });
  assert.deepEqual([h.at(id), h.woken()], [CHECKS, undefined]);
  h.pr(id, 7, { head: "bbb", checks: [check("test", "SUCCESS")] });
  await h.later(MIN);
  assert.match(h.woken() ?? "", /required checks passed/);
  await h.ends();
  assert.equal(h.at(id), "yours: 修好了，决定是否合并");
});

test("two pull requests, one failed and one running: the failure is told once, and the other when it is over", async (t) => {
  const h = setup(t, "hand-back-two-prs");
  const id = h.session("s1");
  h.pr(id, 7, { checks: [check("test", "FAILURE")] });
  h.pr(id, 8, { checks: [check("test", "PENDING")] });
  await h.works(id, { todo: "看两个 PR" });
  assert.match(h.woken() ?? "", /#8[^\n]*still running[\s\S]*#7[^\n]*checks failed/);
  await h.ends();
  await h.later(3 * MIN);
  assert.deepEqual([h.woken(), h.at(id)], [undefined, CHECKS]);
  h.pr(id, 8, { checks: [check("test", "SUCCESS")] });
  await h.later(MIN);
  assert.match(h.woken() ?? "", /#8[^\n]*passed/);
  await h.ends();
  assert.deepEqual([h.woken(), h.at(id)], [undefined, "yours: 检查失败：test"]);
});

test("GitHub does not answer for a new commit: the task is with its assistant only so long, and that is woken only so often", async (t) => {
  const h = setup(t, "hand-back-offline");
  const id = h.session("s1");
  h.pr(id, 7, { checks: [check("test", "SUCCESS")] });
  await h.later(3 * MIN);
  h.offline(true);
  h.pr(id, 7, { head: "bbb" });
  await h.works(id, { todo: "看一下" });
  let wakes = 0;
  for (let i = 0; i < 6; i += 1) {
    await h.later(31 * MIN);
    if (!h.woken()) continue;
    wakes += 1;
    await h.ends();
  }
  assert.deepEqual([wakes, h.at(id)], [2, "yours: 看一下"]);
});

test("the next turn begins before GitHub answered: each turn's end decides of what that turn read", async (t) => {
  const h = setup(t, "hand-back-overlap");
  const [first, second] = [h.session("s1"), h.session("s2")];
  h.pr(h.session("s3"), 7, { checks: [check("test", "SUCCESS")] });
  await h.works(first, { todo: "看 1" });
  h.woken();
  const broke = h.endsSlowly({ exited: true });
  await h.works(second, { todo: "看 2" });
  assert.match(h.woken() ?? "", /s2/);
  await broke();
  assert.deepEqual([h.at(first), h.at(second)], ["yours: 看 1", `${WITH_MOKO} (turns)`]);
  // A turn about something else, over sooner, decides nothing of what the one before read.
  await h.ends();
  const cut = h.session("s4");
  await h.works(cut, { todo: "看 4" });
  h.woken();
  const cutOff = h.endsSlowly({ exited: true });
  h.personWrites(TEST_MAIN);
  await h.ends();
  assert.equal(h.at(cut), WITH_MOKO);
  await cutOff();
  assert.deepEqual([h.at(cut), h.sent.at(-1)?.body], ["yours: 看 4", "等你查看：看 4"]);

  await h.works(second, { todo: "看 2" });
  h.woken();
  const done = h.endsSlowly();
  await h.later(MIN);
  await h.works(second, { todo: "再看 2" });
  assert.match(h.woken() ?? "", /s2/);
  await done();
  assert.equal(h.at(second), `${WITH_MOKO} (turns)`, "the turn before had read what stood then");
  await h.ends();
  assert.deepEqual([h.at(second), h.sent.length], ["yours: 再看 2", 2]);
});

test("a pull request followed by itself, just opened and failing: only its session is told", async (t) => {
  const h = setup(t, "hand-back-taken-up");
  h.followsAll();
  const id = h.session("s1");
  h.pr(id, 7, { mergeable: "CONFLICTING" });
  await h.works(id, { todo: "看一下" });
  assert.deepEqual([h.woken(), h.at(id)], [undefined, CHECKS]);
  // Its session does not get to begin with it after all: what it had reported is handed over as it was.
  h.fixes(id);
  assert.equal(h.woken(), undefined);
  h.personWrites(id);
  h.look();
  h.fixes(id, false);
  h.stops(id);
  assert.deepEqual([h.woken(), h.at(id)], [undefined, CHECKS]);
  await h.later(HOLD_MS);
  assert.match(h.woken() ?? "", /s1[\s\S]*Its session is told of this/);
});

test("checks that fail after more than an hour are still the session's to fix first", async (t) => {
  const h = setup(t, "hand-back-long-checks");
  const id = h.session("s1", "owner");
  h.pr(id, 7, { checks: [check("test", "PENDING"), check("docs", "FAILURE")] });
  const seen = { ids: ["faaa:ci / docs@1"], head: "aaa" };
  writeFollowState(h.store, id, { ...loadFollowState(h.store, id), on: true, approved: [urlOf(7)], prs: { [urlOf(7)]: seen } });
  await h.works(id, { by: { kind: "owner" } });
  h.store.setUnread(id, false);
  await h.later(LATE_MS + 5 * MIN);
  h.pr(id, 7, { checks: [check("test", "FAILURE"), check("docs", "FAILURE")] });
  await h.later(MIN);
  assert.equal(h.at(id), "quiet: 检查失败：test", "that it heard of another check does not count");
});

test("its time for a task came, or the assistant is gone: it is theirs again", async (t) => {
  const h = setup(t, "hand-back-park");
  const id = h.session("s1");
  await h.works(id, { todo: "看一下" });
  h.park(id, 10 * MIN);
  assert.match(h.at(id), /^parked/);
  await h.later(11 * MIN);
  assert.deepEqual([h.at(id), h.sent.length], ["yours: 看一下", 1]);

  const ready = h.session("s2");
  await h.works(ready, { ready: "B 更快" });
  assert.equal(h.at(ready), WITH_MOKO);
  h.gone();
  await h.later(MIN);
  assert.deepEqual([h.at(ready), h.sent.at(-1)?.body], ["yours: B 更快", "可完成：B 更快"]);
});
