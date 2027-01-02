// Tasks: where one stands is worked out from
// its session's facts, its marks, its park and the time (src/tasks/state.ts), and the marks and parks follow a few rules
// when they are written (src/tasks/tasks.ts).

import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/node";
import type { TaskAttention, TaskReason } from "../src/protocol.ts";
import { attentionOf, DONE_BY_SERVER, type HandedBack, type SessionFacts, type SessionPhase, sessionFacts, type TaskMarks } from "../src/tasks/state.ts";
import { DONE_VISIBLE_MS, Tasks } from "../src/tasks/tasks.ts";
import { scratch, testStore } from "./helpers.ts";
import { makeTask, type TaskInput } from "./task-rows.ts";

test("a session is in one phase; a question counts only while it is not running", () => {
  const build = { description: "Build the app", startedAt: 5 };
  assert.deepEqual(sessionFacts({ exists: false, running: true }), { phase: "none" });
  // Its person answered and it runs again: the question's card may not be closed yet.
  assert.deepEqual(sessionFacts({ exists: true, running: true, pendingQuestions: ["Which one?"] }), {
    phase: "running",
    activity: "running",
  });
  assert.deepEqual(sessionFacts({ exists: true, running: false, queued: true, pendingQuestions: ["Which one?"] }), { phase: "running", activity: "queued" });
  assert.deepEqual(sessionFacts({ exists: true, running: false, preparing: true }), { phase: "running", activity: "preparing" });
  assert.deepEqual(sessionFacts({ exists: true, running: false, waitsFor: build, lastError: "boom" }), { phase: "running", activity: "jobs", waitsFor: build });
  // Its turn waits for the command itself.
  assert.deepEqual(sessionFacts({ exists: true, running: true, waitsFor: build }), { phase: "running", activity: "jobs", waitsFor: build });
  assert.deepEqual(sessionFacts({ exists: true, running: false, pendingQuestions: ["Which one?"], lastError: "boom" }), {
    phase: "asking",
    question: "Which one?",
  });
  assert.deepEqual(sessionFacts({ exists: true, running: false, lastError: "boom", unread: true }), {
    phase: "failed",
    error: "boom",
    unread: true,
  });
  assert.deepEqual(sessionFacts({ exists: true, running: false, lastError: "boom" }), { phase: "failed", error: "boom" });
  assert.deepEqual(sessionFacts({ exists: true, running: false, setupFailed: true }), { phase: "failed", error: "setup failed" });
  assert.deepEqual(sessionFacts({ exists: true, running: false, unread: true, checksPending: true, handedBack: "waits" }), {
    phase: "idle",
    unread: true,
    checksPending: true,
    handedBack: "waits",
  });
});

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;

const factsOf = (phase: SessionPhase, extra: Partial<SessionFacts> = {}): SessionFacts => ({
  phase,
  ...(phase === "running" ? { activity: "running" as const } : {}),
  ...(phase === "asking" ? { question: "Q?" } : {}),
  ...(phase === "failed" ? { error: "E" } : {}),
  ...extra,
});

/** The order of `attentionOf` (src/tasks/state.ts), spelled out again, for the tests to hold it to. */
function expectedPlace(task: TaskMarks, facts: SessionFacts, now: number): [TaskAttention, TaskReason] {
  if (task.doneAt) return ["done", "done"];
  if (facts.phase === "asking" || task.needsKind === "input") return ["blocked", "question"];
  const timeCame = task.parkUntil == null || task.parkUntil <= now;
  const handed = facts.handedBack && !task.wokeAt && !(task.parkedAt && timeCame);
  if (facts.phase === "failed" && !handed) return ["blocked", "failed"];
  if (task.parkedAt && !timeCame) return ["parked", "parked"];
  if (handed) return facts.handedBack === "checks" ? ["quiet", "idle"] : ["running", "running"];
  if (facts.checksFailed && facts.phase === "idle") return ["yours", "todo"];
  if (task.needsKind === "review") return ["yours", "todo"];
  if (task.proposedDone) return ["yours", "ready"];
  if (task.wokeAt || (task.parkedAt && timeCame)) return ["yours", "woke"];
  if (facts.phase === "running") return ["running", "running"];
  return facts.unread ? ["news", "reply"] : ["quiet", "idle"];
}

/** Which reasons each place has (src/protocol.ts `TaskReason`). */
const REASONS: Record<TaskAttention, readonly TaskReason[]> = {
  done: ["done"],
  blocked: ["question", "failed"],
  parked: ["parked"],
  yours: ["todo", "ready", "woke"],
  running: ["running"],
  news: ["reply"],
  quiet: ["idle"],
};

test("a task's place is the first row that holds, whatever marks, parks and facts pile up", () => {
  const phases: SessionPhase[] = ["running", "asking", "failed", "idle", "none"];
  let checked = 0;
  for (const doneAt of [null, 5])
    for (const needsKind of [null, "input", "review"] as const)
      for (const proposedDone of [false, true])
        for (const park of ["none", "later", "came"] as const)
          for (const wokeAt of [null, NOW - 1])
            for (const phase of phases)
              for (const unread of [false, true]) {
                const task: TaskMarks = {
                  doneAt,
                  needsKind,
                  needsText: "N",
                  proposedDone,
                  doneNote: "done",
                  ...(park === "none" ? {} : { parkedAt: NOW - DAY, parkNote: "P" }),
                  ...(park === "later" ? { parkUntil: NOW + DAY } : park === "came" ? { parkUntil: NOW - 1 } : {}),
                  wokeAt,
                };
                const facts = factsOf(phase, phase === "idle" ? { unread } : {});
                const { attention, reason } = attentionOf(task, facts, NOW);
                assert.deepEqual([attention, reason], expectedPlace(task, facts, NOW), JSON.stringify({ task, facts }));
                checked++;
              }
  assert.equal(checked, 720);
});

test("the order, row by row: what each place says on its row", () => {
  const mine: TaskMarks = {};
  const at = (task: TaskMarks, facts: SessionFacts = { phase: "idle" }) => {
    const { mark: _, ...place } = attentionOf(task, facts, NOW);
    return place;
  };
  // done.
  assert.deepEqual(at({ ...mine, doneAt: 1, doneNote: "PR #7 merged", needsKind: "input" }, factsOf("asking")), {
    attention: "done",
    reason: "done",
    line: "PR #7 merged",
  });
  // blocked: a question on the session's card, one its assistant wrote on the task, a failure. Before a park.
  const parked = { parkedAt: NOW - DAY, parkUntil: NOW + DAY, parkNote: "下周再说" };
  assert.deepEqual(at({ ...mine, ...parked }, { phase: "asking", question: "Which theme?" }), {
    attention: "blocked",
    reason: "question",
    line: "Which theme?",
  });
  assert.deepEqual(at({ ...mine, needsKind: "input", needsText: "Pick a date" }, { phase: "none" }), {
    attention: "blocked",
    reason: "question",
    line: "Pick a date",
  });
  // A failed session is blocked, ahead of a result or a to-do it had (they no longer win over it).
  assert.deepEqual(at({ ...mine, proposedDone: true, needsKind: "review" }, { phase: "failed", error: "The reply did not finish" }), {
    attention: "blocked",
    reason: "failed",
    line: "The reply did not finish",
  });
  // parked: before what is theirs to do, and before running; the to-do it was set aside with is its line.
  assert.deepEqual(at({ ...mine, ...parked, needsKind: "review", needsText: "看看方案" }, factsOf("running")), {
    attention: "parked",
    reason: "parked",
    line: "看看方案",
  });
  assert.deepEqual(at({ ...mine, ...parked, parkUntil: NOW + 1 }), { attention: "parked", reason: "parked" });
  // yours: a to-do, a result ready to finish, a park whose time came (its note).
  assert.deepEqual(at({ ...mine, needsKind: "review", needsText: "合并 PR" }, factsOf("running")), { attention: "yours", reason: "todo", line: "合并 PR" });
  assert.deepEqual(at({ ...mine, proposedDone: true, doneNote: "PR #7 merged" }), { attention: "yours", reason: "ready", line: "PR #7 merged" });
  assert.deepEqual(at({ ...mine, ...parked, parkUntil: NOW }), { attention: "yours", reason: "woke", line: "下周再说" });
  assert.deepEqual(at({ ...mine, wokeAt: NOW - 5, parkNote: "等财务确认" }, factsOf("running")), { attention: "yours", reason: "woke", line: "等财务确认" });
  // The time came with a to-do on it: the to-do is what comes back.
  assert.deepEqual(at({ ...mine, ...parked, parkUntil: NOW, needsKind: "review", needsText: "看看方案" }), {
    attention: "yours",
    reason: "todo",
    line: "看看方案",
  });
  // running: its session; before a new reply.
  assert.deepEqual(at(mine, factsOf("running", { activity: "queued" })), { attention: "running", reason: "running", activity: "queued" });
  // With its assistant: whatever its session left to do, or failed on, is the assistant's to look at first. Not a question.
  const withAssistant = { attention: "running", reason: "running", activity: "handing_back" };
  const todo = { ...mine, needsKind: "review" as const, needsText: "合并 PR" };
  assert.deepEqual(at(todo, { phase: "idle", handedBack: "waits" }), withAssistant);
  assert.deepEqual(at(mine, factsOf("failed", { handedBack: "looking" })), withAssistant);
  assert.deepEqual(at(todo, { phase: "idle", handedBack: "checks" }), { attention: "quiet", reason: "idle", activity: "checks" });
  assert.equal(at(mine, factsOf("asking", { handedBack: "waits" })).reason, "question");
  // A check that failed with nobody on it is its person's, before the to-do that was written while it ran. Alone it makes no sound.
  const failedCheck = { attention: "yours", reason: "todo", line: "检查未通过：test" };
  assert.deepEqual(at(todo, { phase: "idle", checksFailed: "检查未通过：test" }), failedCheck);
  assert.deepEqual(at({ ...mine, waitingOn: "等 Dana" }, { phase: "idle", checksFailed: "检查未通过：test" }), { ...failedCheck, silent: true });
  // news, then quiet; its pull request's checks hide no reply and are only said.
  assert.deepEqual(at(mine, { phase: "idle", unread: true }), { attention: "news", reason: "reply" });
  assert.deepEqual(at(mine, { phase: "idle", unread: true, checksPending: true }), { attention: "news", reason: "reply" });
  assert.deepEqual(at(mine, { phase: "idle", checksPending: true }), { attention: "quiet", reason: "idle", activity: "checks" });
  assert.deepEqual(at(mine), { attention: "quiet", reason: "idle" });
  // What the server sees it wait for: a follow-up's news first, its checks, then its merge.
  const waits = { checksPending: true, prOpen: true };
  assert.deepEqual(at(mine, { phase: "idle", ...waits, followUp: { next: NOW + DAY } }), {
    attention: "quiet",
    reason: "idle",
    activity: "watching",
    nextCheck: NOW + DAY,
  });
  assert.equal(at(mine, { phase: "idle", ...waits }).activity, "checks");
  assert.equal(at(mine, { phase: "idle", prOpen: true }).activity, "pr");
  // What the work waits on is said while nothing else is up.
  assert.deepEqual(at({ ...mine, waitingOn: "等 Dana" }), { attention: "quiet", reason: "idle", line: "等 Dana" });
});

test("a row has one mark: stopped on its person, else at work, else a reply they have not opened; set aside or done, none", () => {
  const mark = (task: TaskMarks, facts: SessionFacts) => attentionOf(task, facts, NOW).mark;
  const unread = { unread: true };
  const aside = { parkedAt: NOW - DAY, parkUntil: NOW + DAY };
  assert.equal(mark({}, factsOf("asking", unread)), "needs");
  assert.equal(mark({}, factsOf("failed", unread)), "needs");
  assert.equal(mark({}, factsOf("running")), "running");
  // With its assistant it turns only while that is looking at it, and its reply is not its person's to open.
  assert.equal(mark({}, factsOf("idle", { ...unread, handedBack: "looking" })), "running");
  assert.equal(mark({}, factsOf("idle", { ...unread, handedBack: "waits" })), undefined);
  assert.equal(mark({}, factsOf("idle", { ...unread, handedBack: "checks" })), undefined);
  assert.equal(mark({}, factsOf("idle", unread)), "new");
  assert.equal(mark({}, factsOf("idle")), undefined);
  // Their turn: marked while they have not opened the reply that says so, and not for good.
  assert.equal(mark({ needsKind: "review" }, factsOf("idle", unread)), "new");
  assert.equal(mark({ needsKind: "review" }, factsOf("idle")), undefined);
  assert.equal(mark({ needsKind: "review" }, factsOf("running")), "running");
  assert.equal(mark(aside, factsOf("idle", unread)), undefined);
  assert.equal(mark({ doneAt: 1 }, factsOf("idle", unread)), undefined);
});

propTest(
  "any marks, session, park and time give exactly one place and one reason, in the order",
  property(
    gen.bool(),
    gen.constantFrom<"input" | "review" | null>(null, "input", "review"),
    gen.bool(),
    gen.constantFrom<SessionPhase>("running", "asking", "failed", "idle", "none"),
    gen.bool(),
    gen.bool(),
    gen.constantFrom<HandedBack | undefined>(undefined, "checks", "waits", "looking"),
    gen.bool(),
    gen.option(gen.int(-3 * DAY, 3 * DAY)),
    gen.option(gen.int(-3 * DAY, 3 * DAY)),
    gen.bool(),
    (done, needsKind, proposedDone, phase, unread, checksPending, handedBack, failed, parkedAgo, untilIn, woke) => {
      const task: TaskMarks = {
        doneAt: done ? NOW - DAY : null,
        needsKind,
        proposedDone,
        ...(parkedAgo == null ? {} : { parkedAt: NOW - Math.abs(parkedAgo) - 1, parkNote: "note" }),
        ...(untilIn == null ? {} : { parkUntil: NOW + untilIn }),
        wokeAt: woke ? NOW - 1 : null,
      };
      const facts = factsOf(
        phase,
        phase === "idle" || phase === "asking" || phase === "failed"
          ? { unread, checksPending, ...(handedBack ? { handedBack } : {}), ...(failed ? { checksFailed: "Checks failed: test" } : {}) }
          : {},
      );
      const status = attentionOf(task, facts, NOW);
      assert.ok(REASONS[status.attention].includes(status.reason), JSON.stringify(status));
      assert.deepEqual([status.attention, status.reason], expectedPlace(task, facts, NOW));
      // Only what is running says what keeps it busy, and what is idle that checks run; nothing done or parked shows the session's line.
      assert.equal(
        status.activity !== undefined,
        status.attention === "running" || (status.reason === "idle" && (facts.checksPending === true || facts.handedBack === "checks")),
      );
      // As many amber marks as tasks counted beside the inbox.
      assert.equal(status.mark === "needs", status.attention === "blocked");
      if (status.attention === "parked") assert.ok(!status.line || status.line === task.needsText);
    },
  ),
);

/** Tasks over a fresh database; `phase` says what each session is doing. */
function setup() {
  const phase = new Map<string, SessionFacts>();
  let now = 1_000_000_000_000;
  const store = testStore(join(scratch("tasks"), "app.sqlite"));
  const tasks = new Tasks({ store: store.tasks, facts: (id) => phase.get(id) ?? { phase: "idle" }, now: () => now });
  const create = (input: TaskInput) => makeTask(store, tasks, input);
  return { tasks, store, create, phase, tick: (ms: number) => (now += ms), at: () => now };
}

const place = (task: { status: { attention: string; reason: string } } | undefined) => (task ? `${task.status.attention}:${task.status.reason}` : "gone");

test("the marks of a stop are cleared by the next turn and take each other off; what the work waits on is one of them", () => {
  const { tasks, create, phase } = setup();
  phase.set("s1", { phase: "idle" });
  const made = create({ list: "main_u1", title: "询价", id: "s1" });
  assert.equal(place(made), "quiet:idle");

  // The session says what it waits on, in one sentence: it stays among the open ones, with that line.
  let task = tasks.update(made.id, { waitingOn: "等 Dana 报价" }, "session");
  assert.deepEqual([place(task), task.status.line, task.markedBy, task.parkedAt], ["quiet:idle", "等 Dana 报价", "session", null]);

  // Ready to close takes the wait off, and the other way round.
  task = tasks.update(made.id, { proposedDone: true, doneNote: "Dana 回了，报价已记下" });
  assert.deepEqual([place(task), task.waitingOn], ["yours:ready", null]);
  task = tasks.update(made.id, { waitingOn: "没有文档权限" });
  assert.deepEqual([place(task), task.proposedDone, task.doneNote, task.markedBy], ["quiet:idle", false, null, "assistant"]);
  // One reason at a time: needing the person takes the wait off, and a wait takes that off again.
  task = tasks.update(made.id, { needsKind: "review", needsText: "看一下草稿" });
  assert.deepEqual([place(task), task.status.line, task.waitingOn], ["yours:todo", "看一下草稿", null]);
  task = tasks.update(made.id, { waitingOn: "卡在权限" });
  assert.deepEqual([place(task), task.needsKind], ["quiet:idle", null]);
  // Taking a mark off says nothing new: the rest stays.
  assert.equal(tasks.update(made.id, { proposedDone: false }).waitingOn, "卡在权限");
  task = tasks.update(made.id, { waitingOn: null });
  assert.deepEqual([place(task), task.waitingOn, task.markedBy], ["quiet:idle", null, null]);

  // A new turn: its person said "don't wait, do B". Nothing of the last stop stands while it runs or after.
  tasks.update(made.id, { waitingOn: "等 Dana 报价" });
  tasks.turnStarted("s1");
  phase.set("s1", { phase: "running", activity: "running" });
  assert.equal(place(tasks.get(made.id)), "running:running");
  phase.set("s1", { phase: "idle", unread: true });
  task = tasks.get(made.id)!;
  assert.deepEqual([place(task), task.waitingOn], ["news:reply", null]);

  assert.throws(() => tasks.update("task_nope", { title: "x" }), /no such task/);
});

test("the to-do line a turn ends on is the task's mark, and whatever is written after it replaces it", () => {
  const { tasks, create, phase } = setup();
  phase.set("s1", { phase: "idle", unread: true });
  const made = create({ list: "main_u1", title: "改按钮", id: "s1" });
  // The session asked its person to get an approve: theirs to look at.
  tasks.turnEnded("s1", "找人 approve");
  let task = tasks.get(made.id)!;
  assert.deepEqual([place(task), task.status.line, task.markedBy], ["yours:todo", "找人 approve", "session"]);
  // Its assistant found the PR waits on reviewers: its own earlier line is out of date.
  task = tasks.update(made.id, { waitingOn: "Reviewers: approve PR #42" });
  assert.deepEqual([place(task), task.waitingOn], ["news:reply", "Reviewers: approve PR #42"]);
  assert.deepEqual([task.needsKind, task.needsText, task.markedBy], [null, null, "assistant"]);
  // A to-do written after it replaces it.
  tasks.turnEnded("s1", "找人 approve");
  task = tasks.get(made.id)!;
  assert.deepEqual([place(task), task.waitingOn], ["yours:todo", null]);
  // The person did it elsewhere: its assistant takes the line off.
  task = tasks.update(made.id, { needsKind: null });
  assert.deepEqual([task.status, task.markedBy], [{ attention: "news", reason: "reply", mark: "new" }, null]);

  // The session said what it waits on earlier in the turn, then ended on a line: the line is its last word.
  tasks.turnStarted("s1");
  tasks.update(made.id, { waitingOn: "needs the admin password" }, "session");
  tasks.turnEnded("s1", "填一下管理员密码", "session_person");
  task = tasks.get(made.id)!;
  assert.deepEqual([place(task), task.status.line, task.waitingOn, task.markedBy], ["yours:todo", "填一下管理员密码", null, "session_person"]);
  // A turn that ends on no line leaves what it marked; the next turn clears the line.
  tasks.turnStarted("s1");
  assert.equal(tasks.get(made.id)?.needsKind, null);
  tasks.update(made.id, { waitingOn: "Dana" }, "session");
  tasks.turnEnded("s1", undefined);
  assert.equal(tasks.get(made.id)?.waitingOn, "Dana");
  // A question still comes first; running comes after a to-do.
  tasks.turnEnded("s1", "看看");
  phase.set("s1", { phase: "running", activity: "running" });
  assert.equal(place(tasks.get(made.id)), "yours:todo");
  phase.set("s1", { phase: "asking", question: "Which one?" });
  assert.equal(place(tasks.get(made.id)), "blocked:question");
  // A finished task takes no line.
  tasks.close(made.id, "person");
  tasks.turnEnded("s1", "再看看");
  assert.equal(tasks.get(made.id)?.needsKind, null);
});

test("a session that did not say why it stops: what its closing message was read to say is the task's mark", () => {
  const { tasks, create, phase } = setup();
  phase.set("s1", { phase: "idle" });
  create({ list: "main_u1", title: "改按钮", id: "s1" });
  const ends = (...args: Parameters<typeof tasks.turnEnded> extends [string, ...infer R] ? R : never) => {
    tasks.turnEnded("s1", ...args);
    const task = tasks.get("s1")!;
    return [place(task), task.status.line];
  };
  const next = () => tasks.turnStarted("s1");
  tasks.standingRead("s1", { standing: { stands: "person", line: "确认标签顺序" } });
  assert.equal(place(tasks.get("s1")), "quiet:idle", "not before the turn is over: it would be told twice");
  assert.deepEqual(ends(undefined), ["yours:todo", "确认标签顺序"]);
  next();
  tasks.standingRead("s1", { standing: { stands: "others", line: "Dana：批准改动" } });
  assert.deepEqual(ends(undefined), ["quiet:idle", "Dana：批准改动"]);
  next();
  tasks.standingRead("s1", { standing: { stands: "done", line: "日常验收可以换用" } });
  assert.deepEqual(ends(undefined), ["yours:ready", "日常验收可以换用"]);

  // What the session said itself comes first: its line, and a mark it wrote.
  next();
  tasks.standingRead("s1", { standing: { stands: "done", line: "都好了" } });
  assert.deepEqual(ends("合并 PR"), ["yours:todo", "合并 PR"]);
  next();
  tasks.update("s1", { waitingOn: "Dana" }, "session");
  assert.deepEqual(ends(undefined), ["quiet:idle", "Dana"]);

  // A turn cut off after it was read concluded nothing, and leaves nothing for the next one.
  next();
  tasks.standingRead("s1", { standing: { stands: "done", line: "都好了" } });
  tasks.standingRead("s1", undefined);
  assert.deepEqual(ends(undefined), ["quiet:idle", undefined]);
  // Its person set it aside during the turn: that holds.
  tasks.park("s1", tasks.get("s1")!.updatedAt + 3 * DAY);
  tasks.standingRead("s1", { standing: { stands: "person", line: "看看" } });
  assert.equal(ends(undefined)[0], "parked:parked");
});

test("a task's summary says where the work stood at its last stop, and goes when that stop said nothing of it", () => {
  const { tasks, create, phase, tick } = setup();
  phase.set("s1", { phase: "idle" });
  create({ list: "main_u1", title: "修导出", id: "s1" });
  const summary = () => tasks.get("s1")!.summary;
  assert.equal(summary(), "");
  /** One turn: what is written on the task in it, what its closing message was read to say, the to-do it ends on. */
  const turn = ({ writes, reads, todo, goesOn }: { writes?: () => void; reads?: string; todo?: string; goesOn?: boolean }) => {
    tasks.turnStarted("s1");
    writes?.();
    if (reads) tasks.standingRead("s1", { summary: reads });
    tasks.turnEnded("s1", todo, "session", goesOn);
    return summary();
  };
  assert.equal(turn({ reads: "原因已查清，还没改" }), "原因已查清，还没改");
  // Its own to-do says whose move it is, so nothing was read: the older summary may be wrong by now, the to-do is not.
  assert.equal(turn({ todo: "合并 PR" }), "");
  assert.equal(tasks.get("s1")!.status.line, "合并 PR");
  // Its own word as it stops goes before what was read; one from long before the end does not, but is better than none.
  const own = () => void tasks.update("s1", { summary: "PR #12 已开" }, "session");
  const early = () => {
    own();
    tick(6 * 60_000);
  };
  assert.equal(turn({ writes: own, reads: "原因已查清" }), "PR #12 已开");
  assert.equal(turn({ writes: early, reads: "PR #12 已合并" }), "PR #12 已合并");
  assert.equal(turn({ writes: early, todo: "看看" }), "PR #12 已开");
  assert.equal(turn({ writes: () => void tasks.update("s1", { summary: "Dana 接着做" }) }), "Dana 接着做", "its assistant wrote it");
  // The work has not stopped: a command, or a message that waits, starts the next turn. That one ends without a word.
  assert.equal(turn({ goesOn: true }), "Dana 接着做");
  assert.equal(turn({}), "");
  // Cut off after it was read: nobody can say what the half of a turn left.
  turn({ reads: "已发版" });
  tasks.turnStarted("s1");
  tasks.standingRead("s1", { summary: "都好了" });
  tasks.standingRead("s1", undefined);
  tasks.turnEnded("s1", undefined);
  assert.equal(summary(), "");
  // Closed on its person's word in the turn itself: it still ends on where the work stood, and takes no mark.
  assert.equal(turn({ writes: () => void tasks.close("s1", "s1"), reads: "已发版", todo: "看看" }), "已发版");
  assert.deepEqual([tasks.get("s1")!.status.reason, tasks.get("s1")!.needsKind], ["done", null]);
});

test("a turn that only answered something on the side leaves the task as it stood", () => {
  const { tasks, create, phase, tick, at } = setup();
  phase.set("s1", { phase: "idle" });
  create({ list: "main_u1", title: "修导出", id: "s1" });
  const stands = () => {
    const { status, summary, markedBy } = tasks.get("s1")!;
    return [status.attention, status.reason, status.line, summary, markedBy];
  };
  /** Its person writes and the session answers; `during`: what else happens before the turn is over. */
  const aside = (during?: () => void, todo?: string) => {
    if (tasks.finishedOf("s1")) tasks.takenUp("s1");
    tasks.personWrote("s1");
    tasks.turnStarted("s1");
    during?.();
    if (!todo) tasks.standingRead("s1", { standing: "same", summary: "只是那句回答" });
    return tasks.turnEnded("s1", todo, "session_person");
  };
  const marked = (input: Parameters<typeof tasks.update>[1]) => tasks.update("s1", { summary: "PR #12 已开", waitingOn: null, ...input }, "session");

  for (const mark of [
    { needsKind: "review", needsText: "合并 PR" },
    { needsKind: "input", needsText: "用哪个域名？" },
    { waitingOn: "Dana 报价" },
    { proposedDone: true, doneNote: "导出从 71 秒降到 11 秒" },
  ] as const) {
    marked(mark);
    const before = stands();
    assert.equal(aside(), true, "no news to its person");
    assert.deepEqual(stands(), before);
    // Again and again, also when a turn is seen to begin twice.
    aside(() => tasks.turnStarted("s1"));
    assert.deepEqual(stands(), before);
  }
  // Nothing was said of it before: nothing is now, and where the work stood stays.
  tasks.update("s1", { proposedDone: false });
  assert.equal(aside(), false);
  assert.deepEqual(stands(), ["quiet", "idle", undefined, "PR #12 已开", null]);

  // Set aside: so it is again, until the same time, and with its to-do under it.
  marked({ needsKind: "review", needsText: "合并 PR" });
  tasks.park("s1", at() + DAY, "等周一");
  aside(() => assert.equal(tasks.get("s1")!.parkedAt, null));
  const aparted = tasks.get("s1")!;
  assert.deepEqual([place(aparted), aparted.parkUntil, aparted.parkNote, aparted.needsText], ["parked:parked", at() + DAY, "等周一", "合并 PR"]);
  // Another message is on its way as the answer ends: the park is not back while that one runs, but after it.
  tasks.personWrote("s1");
  tasks.turnStarted("s1");
  tasks.standingRead("s1", { standing: "same" });
  assert.equal(tasks.turnEnded("s1", undefined, "session_person", true), false);
  assert.equal(tasks.get("s1")!.parkedAt, null);
  aside();
  assert.equal(place(tasks.get("s1")!), "parked:parked");
  // Taken back by its person while a turn runs: only its to-do is put back.
  tasks.turnStarted("s1");
  tasks.unpark("s1");
  tasks.standingRead("s1", { standing: "same" });
  tasks.turnEnded("s1", undefined);
  assert.deepEqual(stands().slice(1, 4), ["todo", "合并 PR", "PR #12 已开"]);

  // What the session says in the turn, and what a person or its assistant changes on the task, goes before.
  aside(undefined, "选一个名字");
  assert.deepEqual(stands().slice(1, 4), ["todo", "选一个名字", ""]);
  aside(() => void tasks.update("s1", { waitingOn: "CI" }, "session"));
  assert.equal(tasks.get("s1")!.waitingOn, "CI");
  aside(() => void tasks.update("s1", { waitingOn: null }));
  assert.equal(tasks.get("s1")!.waitingOn, null, "taken off in the turn: not put back");
  marked({ needsKind: "review", needsText: "合并 PR" });
  aside(() => void tasks.park("s1", at() + DAY));
  assert.equal(place(tasks.get("s1")!), "parked:parked");
  tasks.unpark("s1");

  // The answer took a command, whose end starts the turn that gives it.
  marked({ needsKind: "review", needsText: "合并 PR" });
  tasks.turnStarted("s1");
  tasks.turnEnded("s1", undefined, "session_person", true);
  assert.deepEqual([tasks.get("s1")!.needsKind, tasks.get("s1")!.summary], [null, "PR #12 已开"]);
  tick(60_000);
  aside();
  assert.deepEqual(stands().slice(1, 4), ["todo", "合并 PR", "PR #12 已开"]);
  // Cut off, or not read: nobody can say that it still holds. The next turn does not bring it back either.
  tasks.turnStarted("s1");
  tasks.turnEnded("s1", undefined);
  assert.deepEqual(stands().slice(1, 4), ["idle", undefined, ""]);
  aside();
  assert.equal(tasks.get("s1")!.needsKind, null);

  // Finished: finishing it again is its person's, with what came out of it still there.
  marked({ proposedDone: true, doneNote: "已发版" });
  tasks.close("s1", "person");
  aside();
  assert.deepEqual(stands().slice(0, 4), ["yours", "ready", "已发版", "PR #12 已开"]);
  // Work that moved on is read as such.
  tasks.turnStarted("s1");
  tasks.standingRead("s1", { standing: { stands: "others", line: "Dana：审查" }, summary: "PR #13 已开" });
  tasks.turnEnded("s1", undefined);
  assert.deepEqual(stands().slice(1, 4), ["idle", "Dana：审查", "PR #13 已开"]);
});

test("a merged pull request finishes a task, unless it is stopped on its person or at work", () => {
  const { tasks, create, phase, at } = setup();
  const task = create({ list: "main_u1", title: "修登录", id: "s1" });
  phase.set("s1", { phase: "running", activity: "running" });
  assert.equal(tasks.prMerged("s1", 12), undefined, "its session is still at work");
  phase.set("s1", { phase: "asking", question: "合并吗？" });
  assert.equal(tasks.prMerged("s1", 12), undefined, "a question waits on its person");
  phase.set("s1", { phase: "failed", error: "boom" });
  assert.equal(tasks.prMerged("s1", 12), undefined, "it stopped on an error");
  phase.set("s1", { phase: "idle" });
  tasks.update(task.id, { needsKind: "input", needsText: "哪个日期？" });
  assert.equal(tasks.prMerged("s1", 12), undefined, "its assistant asked its person something");
  // Whatever else it stopped on was about getting there: the ask to merge, the review it waited for.
  const stops = [
    () => tasks.turnEnded("s1", "合并 PR"),
    () => tasks.update(task.id, { waitingOn: "等 CI 和评审" }, "session"),
    () => tasks.update(task.id, { needsKind: null, waitingOn: null }),
  ];
  for (const [i, stop] of stops.entries()) {
    stop();
    const finished = tasks.prMerged("s1", 20 + i);
    assert.deepEqual([place(finished), finished?.status.line, finished?.doneBy], ["done:done", `PR #${20 + i} merged`, DONE_BY_SERVER]);
    // Its person asks for one more thing: open again, and the same merge does not finish it twice.
    tasks.turnStarted("s1");
    assert.deepEqual([place(tasks.get(task.id)), tasks.prMerged("s1", 20 + i)], ["quiet:idle", undefined]);
  }
  // Marked ready before the merge, by its assistant: the line it was given stays.
  tasks.update(task.id, { proposedDone: true, doneNote: "登录修好了" });
  assert.equal(tasks.prMerged("s1", 30)?.status.line, "登录修好了");
  tasks.reopen(task.id);
  // Merged while its person had it set aside: it comes back when they said, and stays until they act on it.
  tasks.park(task.id, at() + DAY, "周一看线上");
  assert.equal(tasks.prMerged("s1", 31), undefined);
  assert.equal(place(tasks.get(task.id)), "parked:parked");
  tasks.unpark(task.id);
  assert.deepEqual([tasks.prMerged("s1", 31), place(tasks.get(task.id))], [undefined, "quiet:idle"]);
  // Merged while a follow-up looks after it: what the follow-up finds is not finished away, then or later.
  assert.equal(tasks.prMerged("s1", 32, undefined, true), undefined);
  tasks.update(task.id, { needsKind: "review", needsText: "新版发出来了" });
  assert.deepEqual([tasks.prMerged("s1", 32), place(tasks.get(task.id))], [undefined, "yours:todo"]);
  // The follow-up ended before the merge was seen: its finding stays all the same.
  tasks.followUpCame(task.id, "已合并，可以发公告了");
  assert.deepEqual([tasks.prMerged("s1", 33), tasks.get(task.id)?.status.line], [undefined, "已合并，可以发公告了"]);
  // A week without news on a review that never came: the merge answers that.
  tasks.update(task.id, { waitingOn: "等评审" });
  tasks.weekWithoutNews(task.id, "一周没有动静：等评审");
  assert.equal(place(tasks.get(task.id)), "yours:todo");
  assert.equal(place(tasks.prMerged("s1", 34)), "done:done");
  assert.equal(tasks.prMerged("s-unknown", 1), undefined);
});

test("finished while it is set aside: done, and the park says nothing any more; taken up again it stands where its session does", () => {
  const { tasks, create, phase, at } = setup();
  const task = create({ list: "main_u1", title: "订会议室", id: "s1" });
  phase.set("s1", { phase: "failed", error: "boom" });
  assert.equal(place(tasks.get(task.id)), "blocked:failed");
  phase.set("s1", { phase: "idle" });
  tasks.update(task.id, { waitingOn: "Dana" }, "session");
  tasks.park(task.id, at() + DAY, "明天看");
  const done = tasks.close(task.id, "person");
  assert.deepEqual([place(done), done.doneBy, done.parkedAt, done.parkNote, done.waitingOn], ["done:done", "person", null, null, null]);
  // Finished once: nothing after it says otherwise.
  assert.equal(tasks.close(task.id, DONE_BY_SERVER).doneBy, "person");
  assert.equal(place(tasks.reopen(task.id)), "quiet:idle");
});

test("whatever starts working in a finished task puts it back on the list", () => {
  const { tasks, create } = setup();
  for (const by of ["person", "main_u1", DONE_BY_SERVER]) {
    const { id } = create({ list: "main_u1" });
    tasks.close(id, by);
    tasks.turnStarted(id);
    assert.equal(tasks.get(id)?.doneAt, null, by);
  }
});

test("whose list a task is on stays when another assistant is the one it reports to", () => {
  const { tasks, store, create } = setup();
  const { id } = create({ list: "assistant_u1_work" });
  store.setOwnerConversation(id, "main_u1");
  assert.equal(tasks.get(id)?.list, "assistant_u1_work");
  tasks.moveList("u1", "assistant_u1_work", "main_u1");
  assert.equal(tasks.get(id)?.list, "main_u1");
});

test("lists keep a finished task for three days; after that it is among the finished ones, a page at a time", () => {
  const { tasks, store, create, tick, at } = setup();
  const a = create({ list: "main_u1", title: "  Prime   周报 ", sourceKey: "jira:OK-1" });
  const b = create({ list: "assistant_u1_work", title: "别的事" });
  create({ userId: "u2", list: "main_u2", title: "Prime 周报" });
  const ids = (list: readonly { id: string }[]) => list.map((t) => t.id);
  assert.deepEqual(ids(tasks.list("u1")).sort(), [a.id, b.id].sort());
  assert.deepEqual(ids(tasks.list("u1", { list: "assistant_u1_work" })), [b.id]);
  tasks.close(a.id, "person");
  assert.equal(store.tasks.ofSource("u1", "jira:OK-1", at() - 1), a.id, "just finished: not started again");
  assert.equal(store.tasks.ofSource("u2", "jira:OK-1", 0), undefined, "never across people");
  tick(DONE_VISIBLE_MS - 1000);
  assert.equal(tasks.list("u1").length, 2);
  tick(2000);
  assert.deepEqual(ids(tasks.list("u1")), [b.id]);

  // Two finished in the same millisecond, over the edge of a page.
  const c = create({ list: "main_u1" });
  tasks.close(b.id, "person");
  tasks.close(c.id, "person");
  const all: string[] = [];
  for (let page = tasks.finished("u1", 1); ; page = tasks.finished("u1", 1, { id: all.at(-1)!, doneAt: tasks.get(all.at(-1)!)!.doneAt! })) {
    all.push(...ids(page.tasks));
    if (!page.more) break;
  }
  assert.deepEqual([...all].sort(), [a.id, b.id, c.id].sort());
  assert.equal(all.at(-1), a.id, "the last finished first");
});

test("what changed since last looked at: the first look only takes stock; what the person did is theirs", () => {
  const { tasks, create, phase, at } = setup();
  const look = () => {
    const shown = tasks.shown("u1");
    return { ...shown, transitions: tasks.transitions("u1", shown.tasks) };
  };
  const task = create({ list: "main_u1", title: "查日志", id: "s1" });
  phase.set("s1", { phase: "running", activity: "running" });
  let seen = look();
  assert.deepEqual([seen.changed, seen.transitions.length, seen.tasks.length], [true, 0, 1]);
  seen = look();
  assert.deepEqual([seen.changed, seen.transitions.length], [false, 0]);

  phase.set("s1", { phase: "idle" });
  tasks.turnEnded("s1", "看看结果");
  seen = look();
  assert.equal(seen.changed, true);
  assert.deepEqual(
    seen.transitions.map((t) => [t.task.id, t.from, place(t.task), t.byPerson]),
    [[task.id, { attention: "running", reason: "running" }, "yours:todo", undefined]],
  );
  // Something a row shows changed, its place did not.
  tasks.turnEnded("s1", "看看新的结果");
  seen = look();
  assert.deepEqual([seen.changed, seen.transitions.length], [true, 0]);
  // Set aside by its person, and taken back: changes of place, theirs.
  tasks.park(task.id, at() + DAY, "明天看");
  seen = look();
  assert.deepEqual(
    seen.transitions.map((t) => [place(t.task), t.byPerson]),
    [["parked:parked", true]],
  );
  tasks.unpark(task.id);
  seen = look();
  assert.deepEqual(
    seen.transitions.map((t) => [place(t.task), t.byPerson]),
    [["yours:todo", true]],
  );
  // A new task is a transition from nothing.
  const other = create({ list: "main_u1", title: "另一件" });
  seen = look();
  assert.deepEqual(
    seen.transitions.map((t) => [t.task.id, t.from, place(t.task)]),
    [[other.id, undefined, "quiet:idle"]],
  );
  assert.deepEqual(tasks.owners(), ["u1"]);
});

test("its pull request's checks keep no stopped task running; a question or a to-do still comes first", () => {
  const asking = attentionOf({}, sessionFacts({ exists: true, running: false, pendingQuestions: ["Ship it?"], unread: true, checksPending: true }), NOW);
  assert.deepEqual(asking, { attention: "blocked", reason: "question", line: "Ship it?", mark: "needs" });

  const ready = attentionOf({ proposedDone: true, doneNote: "PR merged" }, sessionFacts({ exists: true, running: false, unread: true }), NOW);
  assert.deepEqual(ready, { attention: "yours", reason: "ready", line: "PR merged", mark: "new" });

  const checks = attentionOf({}, sessionFacts({ exists: true, running: false, unread: true, checksPending: true }), NOW);
  assert.deepEqual(checks, { attention: "news", reason: "reply", mark: "new" });
});

test("a park ends: its person takes it back, writes in its session, or its time comes; one more reply does not end it", () => {
  const { tasks, store, create, phase, tick, at } = setup();
  phase.set("s1", { phase: "idle" });
  const made = create({ list: "main_u1", title: "看方案", id: "s1" });
  tasks.turnEnded("s1", "看看方案");
  // The person sets it aside until tomorrow: the to-do stays, and is its row's line.
  let task = tasks.park(made.id, at() + DAY, "明天上午");
  assert.deepEqual([place(task), task.status.line, task.parkNote, task.needsKind], ["parked:parked", "看看方案", "明天上午", "review"]);
  // One more reply in its session (a turn its assistant started, ending on no line) does not end it.
  phase.set("s1", { phase: "idle", unread: true });
  tasks.turnStarted("s1");
  tasks.turnEnded("s1", undefined);
  assert.equal(place(tasks.get(made.id)), "parked:parked");
  // The new turn cleared its to-do; its person's park stays.
  assert.equal(tasks.get(made.id)?.needsKind, null);
  // (5) Taken back: where it stands without the park.
  assert.equal(place(tasks.unpark(made.id)), "news:reply");
  // (2) Its person writes in its session.
  tasks.park(made.id, at() + DAY);
  tasks.personWrote(made.id);
  assert.deepEqual([place(tasks.get(made.id)), tasks.get(made.id)?.parkedAt], ["news:reply", null]);
  // (3) Its time comes with nothing else on it: back as itself, its note the line, until its person acts.
  phase.set("s1", { phase: "idle" });
  tasks.park(made.id, at() + DAY, "等财务确认金额");
  assert.equal(tasks.parkTimeCame(made.id), undefined, "not yet");
  tick(DAY);
  task = tasks.parkTimeCame(made.id)!;
  assert.deepEqual([place(task), task.status.line, task.parkedAt, task.wokeAt], ["yours:woke", "等财务确认金额", null, at()]);
  assert.equal(tasks.parkTimeCame(made.id), undefined, "once");
  tick(DAY);
  assert.equal(place(tasks.get(made.id)), "yours:woke");
  // A turn its assistant starts there is not its person acting on it.
  tasks.turnStarted("s1");
  assert.deepEqual([place(tasks.get(made.id)), tasks.get(made.id)?.status.line], ["yours:woke", "等财务确认金额"]);
  // Told that it still waits, their assistant says so: that answers it.
  const back = tasks.get(made.id)!;
  assert.equal(place(tasks.update(made.id, { waitingOn: "还在等财务" })), "quiet:idle");
  store.tasks.update(made.id, { waitingOn: null, markedBy: null, wokeAt: back.wokeAt, parkNote: back.parkNote });
  tasks.personWrote(made.id);
  assert.deepEqual([place(tasks.get(made.id)), tasks.get(made.id)?.wokeAt], ["quiet:idle", null]);
  // ... or with a to-do on it: the to-do comes back, as it was.
  tasks.turnEnded("s1", "看看草稿");
  tasks.park(made.id, at() + 1);
  tick(1);
  task = tasks.parkTimeCame(made.id)!;
  assert.deepEqual([place(task), task.status.line, task.wokeAt], ["yours:todo", "看看草稿", null]);
  // Parked again after it woke: parked, and it no longer says it woke.
  tasks.update(made.id, { needsKind: null });
  tasks.park(made.id, at() + 1, "x");
  tick(1);
  tasks.parkTimeCame(made.id);
  assert.equal(place(tasks.park(made.id, at() + 1)), "parked:parked");
  assert.equal(tasks.get(made.id)?.wokeAt, null);
  // A finished task cannot be set aside.
  tasks.close(made.id, "person");
  assert.throws(() => tasks.park(made.id, at() + 1), /done/);
});

test("its person's park stays while the session goes on in the background; what needs them ends it for good", () => {
  const { tasks, create, phase, tick, at } = setup();
  phase.set("s1", { phase: "idle" });
  const a = create({ list: "main_u1", title: "等 Dana", id: "s1" });
  tasks.park(a.id, at() + DAY, "先放着");
  tasks.turnStarted("s1");
  phase.set("s1", { phase: "running", activity: "running" });
  assert.equal(place(tasks.get(a.id)), "parked:parked");
  // An assistant can neither take it off nor write over it with what the work waits on.
  tasks.update(a.id, { waitingOn: "等 Dana 的报价" });
  tasks.update(a.id, { waitingOn: null });
  assert.deepEqual([place(tasks.get(a.id)), tasks.get(a.id)?.parkNote], ["parked:parked", "先放着"]);
  // Something that needs its person ends it for good (the watch calls this when it finds the task blocked).
  phase.set("s1", { phase: "asking", question: "哪个？" });
  assert.equal(place(tasks.get(a.id)), "blocked:question");
  tasks.needsPerson(a.id);
  phase.set("s1", { phase: "idle" });
  assert.deepEqual([place(tasks.get(a.id)), tasks.get(a.id)?.parkedAt], ["quiet:idle", null]);
  // Set aside in the very turn that ends on a to-do, in answer to its person ("remind me on Monday"): it holds. A turn
  // that went on in the background and ends on one needs them now.
  tasks.park(a.id, at() + DAY);
  tasks.turnEnded("s1", "合并 PR", "session_person");
  assert.equal(place(tasks.get(a.id)), "parked:parked");
  tasks.turnEnded("s1", "合并 PR", "session");
  assert.equal(place(tasks.get(a.id)), "yours:todo");
  // A to-do it was set aside with comes back with it.
  tasks.turnEnded("s1", "需要你：看看方案");
  const task = tasks.park(a.id, at() + DAY);
  assert.deepEqual([place(task), task.status.line], ["parked:parked", "需要你：看看方案"]);
  tick(DAY);
  assert.deepEqual([place(tasks.get(a.id)), tasks.get(a.id)?.status.line], ["yours:todo", "需要你：看看方案"]);
});
