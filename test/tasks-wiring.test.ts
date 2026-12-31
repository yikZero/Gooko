// Tasks where they meet the rest of the server: the facts of a session as the task
// state reads them, what the bridge tools may do, a session getting its task, and what is notified.

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PREAMBLES } from "../extensions/preamble.ts";
import { assistantDir, saveAssistant } from "../src/assistant.ts";
import { applyInputToAttention } from "../src/attention/rules.ts";
import type { ConversationHost } from "../src/conversations.ts";
import { handleGookoDialog } from "../src/gooko/dialog.ts";
import type { CreateSession } from "../src/gooko/helpers.ts";
import { buildLaunch } from "../src/gooko/launch.ts";
import { ensurePersonGooko } from "../src/gooko/person.ts";
import type { JobRecord } from "../src/jobs/jobs.ts";
import { saveProject } from "../src/projects.ts";
import type { ConversationInfo } from "../src/protocol.ts";
import type { PushNotifyEvent } from "../src/push/routing.ts";
import { noteClientLanguage } from "../src/reply-language.ts";
import { validateScheduleInput } from "../src/routines/scheduler.ts";
import { loadPersonSettings, savePersonSettings } from "../src/settings.ts";
import { prBadgeOf } from "../src/shared/pr-tone.ts";
import { taskInfoOf } from "../src/tasks/requests.ts";
import { sessionFactsOf, TaskWatch } from "../src/tasks/watch.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore, zhError } from "./helpers.ts";

/** A reply, and the to-do it wraps up with. */
const said = (text: string, { todo, ...extra }: { todo?: string; [key: string]: unknown } = {}) => ({
  type: "message",
  message: {
    role: "assistant",
    content: [{ type: "text", text }, ...(todo ? [{ type: "toolCall", id: "w", name: "wrap_up", arguments: { todo } }] : [])],
    ...extra,
  },
});
const person = (text: string) => ({ type: "message", message: { role: "user", content: [{ type: "text", text }] } });
const asked = (question: string) => ({
  type: "message",
  message: { role: "assistant", content: [{ type: "toolCall", id: "ask-1", name: "ask_user", arguments: { questions: [{ question }] } }] },
});

/** GitHub answered a look at every session's pull requests: what the list says is all of them. */
const answered = { sure: () => true, want: () => undefined, turnStarted: () => undefined, look: async () => true };

/** A store with the owner's Gooko and one assistant, a host whose facts the test sets, and the tasks over them. */
function setup(name: string) {
  const root = scratch(name);
  const home = testHome(root);
  const store = testStore(join(root, "app.sqlite"));
  const running = new Set<string>();
  const busy = new Set<string>();
  const settling = new Set<string>();
  const info = new Map<string, Partial<ConversationInfo>>();
  const watchers: (() => void)[] = [];
  const noted: { to: string; subject: string; text: string; details?: unknown }[] = [];
  const host = {
    listChanged: () => undefined,
    isRunning: (id: string) => running.has(id),
    isBusy: (id: string) => running.has(id) || busy.has(id),
    isSettling: (id: string) => settling.has(id),
    conversationInfo: (id: string) => info.get(id),
    watchList: (watcher: () => void) => {
      watchers.push(watcher);
      return () => undefined;
    },
    lastClient: () => undefined,
    lastTurnActor: () => undefined,
    recycle: async () => true,
  } as unknown as ConversationHost;
  ensurePersonGooko(home, store, host, TEST_USER);
  const work = saveAssistant(home, { name: "Biscuit", userId: TEST_USER }).assistant;
  store.upsertConversation({ id: work.conversationId, kind: "assistant", cwd: root, title: "Biscuit", userId: TEST_USER, ownerConversation: TEST_MAIN });
  const sent: PushNotifyEvent[] = [];
  const watch = new TaskWatch(home, store, host, (event) => sent.push(event));
  watch.prs = answered;
  let n = 0;
  let seq = 0;
  const session = (owner: string, options: { project?: string; followUp?: boolean; title?: string } = {}) => {
    const id = `session-${++n}`;
    store.upsertConversation({ id, kind: "session", cwd: root, title: id, userId: TEST_USER, origin: "gooko", ownerConversation: owner, ...options });
    return id;
  };
  const add = (id: string, ...entries: Record<string, unknown>[]) => {
    const appended = store.appendEntries(
      id,
      entries.map((entry) => ({ id: `e${++seq}`, ...entry })),
    );
    for (const entry of entries) {
      const msg = (
        entry as { message?: { role?: string; content?: { type?: string; id?: string; name?: string; arguments?: { questions?: { question?: string }[] } }[] } }
      ).message;
      if (msg?.role === "user") {
        applyInputToAttention(store.attention, { conversationId: id, commandKey: `k-${seq}`, origin: "owner", intent: "chat" });
      } else if (msg?.role === "assistant" && Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (block.type === "toolCall" && block.name === "ask_user" && Array.isArray(block.arguments?.questions)) {
            const callId = `${block.id ?? "ask"}-${++seq}`;
            store.attention.open({
              id: callId,
              conversationId: id,
              kind: "question",
              payload: {
                callId,
                questions: block.arguments.questions.map((q, index) => ({
                  id: `${callId}:${index}`,
                  callId,
                  index,
                  question: q.question ?? "",
                  kind: "approval",
                  multiSelect: false,
                  options: [],
                })),
              },
            });
          }
        }
      }
    }
    return appended;
  };
  const awaited = new Set<string>();
  const created: CreateSession[] = [];
  const ctx = {
    home,
    store,
    host,
    browser: {} as never,
    computer: {} as never,
    macApps: {} as never,
    machines: {} as never,
    secrets: {} as never,
    scheduler: {} as never,
    activeRuns: new Map(),
    dreams: {} as never,
    onlineDevices: () => [],
    assistants: () => [work],
    saveAssistant: async () => {
      throw new Error("unused");
    },
    deleteAssistant: async () => undefined,
    routineTargetConversation: () => TEST_MAIN,
    noteTo: (to: string, subject: string, text: string, options?: boolean | { details?: unknown }) =>
      void noted.push({ to, subject, text, details: typeof options === "object" ? options.details : undefined }),
    createSession: (request: CreateSession) => {
      created.push(request);
      return session(request.ownerConversation ?? TEST_MAIN, {
        ...(request.project ? { project: request.project } : {}),
        ...(request.title ? { title: request.title } : {}),
        followUp: request.followUp === true,
      });
    },
    addSessionWorktree: async () => {
      throw new Error("unused");
    },
    cancelWarmRefill: async () => undefined,
    projectsChanged: () => undefined,
    scheduleWarmRefill: () => undefined,
    saveSchedule: () => {
      throw new Error("unused");
    },
    mcp: {} as never,
    jobs: { awaited: (row: { readonly id: string }) => awaited.has(row.id) } as never,
    room: {} as never,
    tasks: watch.tasks,
  };
  const main = store.conversation(TEST_MAIN)!;
  const biscuit = store.conversation(work.conversationId)!;
  const call = <T = Record<string, unknown>>(row: typeof main, method: string, input: Record<string, unknown> = {}) =>
    handleGookoDialog(ctx, row, method, input) as Promise<T>;
  return {
    home,
    store,
    host,
    watch,
    tasks: watch.tasks,
    sent,
    running,
    busy,
    settling,
    awaited,
    info,
    session,
    add,
    call,
    main,
    biscuit,
    work,
    created,
    watchers,
    noted,
  };
}

test("the facts of a session: running hides the last reply's question; the to-do line a turn ends on is its task's mark", () => {
  const { store, host, running, busy, settling, info, session, add, tasks, watch } = setup("task-facts");
  assert.deepEqual(sessionFactsOf(store, host, "nope"), { phase: "none" });
  const id = session(TEST_MAIN);
  const task = tasks.update(id, { title: "做一下" });
  assert.deepEqual(sessionFactsOf(store, host, id), { phase: "idle" });
  add(id, person("做一下"), said("做好了，开了 PR。", { todo: "看看 PR" }));
  // Settled while a queued message already runs the next turn: that turn says where things stand, not this line.
  running.add(id);
  watch.turnEnded(id);
  assert.equal(tasks.get(task.id)?.needsKind, null);
  assert.deepEqual(sessionFactsOf(store, host, id), { phase: "running", activity: "running" });
  running.delete(id);
  watch.turnEnded(id, "session_person");
  assert.deepEqual([tasks.get(task.id)?.status.reason, tasks.get(task.id)?.status.line, tasks.get(task.id)?.markedBy], ["todo", "看看 PR", "session_person"]);
  // Its process being reclaimed or restarted is not work: what its last reply said still stands.
  busy.add(id);
  assert.deepEqual([sessionFactsOf(store, host, id), tasks.get(task.id)?.status.reason], [{ phase: "idle" }, "todo"]);
  busy.delete(id);
  // A turn that has ended but is still settling has not said where it stopped: not idle yet.
  settling.add(id);
  assert.deepEqual(sessionFactsOf(store, host, id), { phase: "running", activity: "running" });
  settling.delete(id);
  // A message of its person's that got no reply (the turn was cut): the reply before it is no longer the last word.
  watch.turnStarted(id);
  add(id, person("等等，先别合"));
  watch.turnEnded(id);
  assert.deepEqual([sessionFactsOf(store, host, id), tasks.get(task.id)?.needsKind], [{ phase: "idle" }, null]);
  add(id, said("好，不合。"), person("好"), asked("合并还是再等等？"));
  assert.deepEqual(sessionFactsOf(store, host, id), { phase: "asking", question: "合并还是再等等？" });
  add(id, person("合并"), said("", { stopReason: "error", errorMessage: "overloaded" }));
  assert.equal(sessionFactsOf(store, host, id).phase, "failed");
  add(id, person("再试一次"), said("合并了。"));
  store.setUnread(id, true);
  info.set(id, { pr: prBadgeOf({ number: 7, url: "https://example.com/pr/7", state: "OPEN", draft: false, checks: "pending" }), runningJobs: 0 });
  assert.deepEqual(sessionFactsOf(store, host, id), { phase: "idle", unread: true, checksPending: true });
  const failed = prBadgeOf({ number: 7, url: "https://example.com/pr/7", state: "OPEN", draft: false, checks: "fail" });
  info.set(id, { pr: failed, runningJobs: 0 });
  assert.deepEqual(sessionFactsOf(store, host, id), { phase: "idle", unread: true }, "one whose checks failed does not wait to be merged");
  // Its result waits to be handed to the assistant that opened it.
  store.addNote(TEST_MAIN, "session finished", id, "action");
  assert.equal(sessionFactsOf(store, host, id).handingBack, true);
  // A reply that failed is no stop on its to-do line; while the server drains, a turn it lets finish still says one.
  watch.turnStarted(id);
  add(id, person("再改"), said("改了一半。", { todo: "看看", stopReason: "error", errorMessage: "overloaded" }));
  watch.turnEnded(id);
  assert.equal(tasks.get(task.id)?.needsKind, null);
  watch.stop();
  add(id, person("继续"), said("改好了。", { todo: "看看改动" }));
  watch.turnEnded(id);
  assert.equal(tasks.get(task.id)?.needsText, "看看改动");
  // A command whose end starts its next turn keeps it at work; one it only left open (a dev server) does not.
  info.set(id, { runningJobs: 1 });
  assert.equal(sessionFactsOf(store, host, id).phase, "idle");
  const build = { description: "Build the app", startedAt: 5 };
  assert.deepEqual(sessionFactsOf(store, host, id, build), { phase: "running", activity: "jobs", waitsFor: build });
  store.archiveConversation(id);
  assert.deepEqual(sessionFactsOf(store, host, id), { phase: "none" });
});

test("a to-do given with wrap_up marks a task as the hidden line did; quick replies alone do not", () => {
  const { tasks, watch, session, add } = setup("task-wrap-up");
  const wrapped = (args: Record<string, unknown>) => [
    {
      type: "message",
      message: {
        role: "assistant",
        content: [
          { type: "text", text: "做好了。" },
          { type: "toolCall", id: "w", name: "wrap_up", arguments: args },
        ],
        stopReason: "toolUse",
      },
    },
    { type: "message", message: { role: "toolResult", toolCallId: "w", toolName: "wrap_up", content: [{ type: "text", text: "{}" }], isError: false } },
  ];
  const id = session(TEST_MAIN);
  const task = tasks.update(id, { title: "做一下" });
  add(id, person("做一下"), ...wrapped({ todo: "看看 PR", replies: [{ label: "合并" }] }));
  watch.turnEnded(id);
  assert.deepEqual([tasks.get(task.id)?.status.reason, tasks.get(task.id)?.status.line], ["todo", "看看 PR"]);
  const other = session(TEST_MAIN);
  const offered = tasks.update(other, { title: "再做一下" });
  add(other, person("再做一下"), ...wrapped({ replies: [{ label: "继续" }] }));
  watch.turnEnded(other);
  assert.equal(tasks.get(offered.id)?.needsKind, null);
});

test("a session that ends without a word on its task: its closing message is asked for, and marks the task once the turn is over", async () => {
  const { tasks, watch, session, add, store, call, running, awaited, sent } = setup("task-standing");
  const id = session(TEST_MAIN, { title: "Pick a tool" });
  const row = store.conversation(id)!;
  watch.sync();
  const asks = async () => (await call<{ unsaid: boolean }>(row, "own_task_standing")).unsaid;
  running.add(id);
  assert.deepEqual(await call(row, "own_task_standing"), { unsaid: true, title: "Pick a tool" });
  // It is not over: a command will start its next turn; or it said so itself.
  awaited.add(id);
  assert.deepEqual(await call(row, "own_task_standing"), { unsaid: false, title: "Pick a tool" });
  awaited.delete(id);
  tasks.update(id, { waitingOn: "Dana" }, "session");
  assert.equal(await asks(), false);
  tasks.update(id, { waitingOn: null }, "session");

  add(id, person("Which one?"), said("Take B, once you have confirmed its price."));
  await call(row, "own_task_standing", { stands: "person", line: "Confirm the price of B", summary: "B is the pick; its price is open." });
  watch.sync();
  assert.equal(sent.length, 0);
  running.delete(id);
  watch.turnEnded(id);
  watch.sync();
  assert.deepEqual([tasks.get(id)?.status.reason, tasks.get(id)?.status.line], ["todo", "Confirm the price of B"]);
  assert.deepEqual(
    sent.map((event) => event.body),
    ["Ready to review: Confirm the price of B"],
  );
  // The next turn only answers a question on the side. It is asked for with how the task stood, goes back to that, and
  // its person, who was told of it once, is not told again.
  running.add(id);
  watch.turnStarted(id);
  assert.deepEqual(await call(row, "own_task_standing"), {
    unsaid: true,
    title: "Pick a tool",
    summary: "B is the pick; its price is open.",
    before: { stands: "person", line: "Confirm the price of B" },
  });
  watch.sync();
  add(id, person("Is B open source?"), said("Yes, MIT."));
  await call(row, "own_task_standing", { stands: "same" });
  running.delete(id);
  watch.turnEnded(id);
  watch.sync();
  assert.deepEqual(taskInfoOf(tasks.get(id)!).row, { line: "Confirm the price of B" });
  assert.equal(sent.length, 1);

  // Stopped just after it was read: what was read is not taken for what the turn came to.
  running.add(id);
  watch.turnStarted(id);
  add(id, person("And the docs?"), said("They are fine."));
  await call(row, "own_task_standing", { stands: "done", line: "The docs are fine" });
  running.delete(id);
  watch.turnEnded(id, "session_person", 0, true);
  assert.deepEqual(taskInfoOf(tasks.get(id)!).row, { word: "idle" });

  // The next message is stored before this turn is seen to end: what this one ended on is how that one finds the task,
  // and a line that is new after it is told.
  running.add(id);
  watch.turnStarted(id);
  add(id, person("Go"), said("PR #12 is open.", { todo: "Merge PR #12" }), person("Is it big?"));
  watch.turnEnded(id);
  assert.deepEqual(tasks.stoodBefore(id), { stands: "person", line: "Merge PR #12" });
  add(id, said("40 lines."));
  await call(row, "own_task_standing", { stands: "same" });
  running.delete(id);
  watch.turnEnded(id);
  assert.equal(tasks.get(id)?.status.line, "Merge PR #12");
  tasks.update(id, { needsKind: "input", needsText: "Which branch?" });
  watch.sync();
  assert.equal(sent.at(-1)?.body, "Needs your answer: Which branch?");

  // A question on a card is its own reason.
  tasks.update(id, { needsKind: null });
  watch.turnStarted(id);
  add(id, asked("B or C?"));
  assert.equal(await asks(), false);
  await assert.rejects(() => call(row, "own_task_standing", { stands: "someone", line: "x" }), /stands is one of/);
  watch.stop();
  store.close();
});

test("the row of a task at work says what its session last said in this turn, and the apps get that once in a while", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.UTC(2026, 11, 1) });
  const { tasks, watch, session, add, store, running } = setup("task-says");
  const id = session(TEST_MAIN);
  const says = (text: string) =>
    watch.stored({ id, kind: "session" }, [{ type: "message", message: { role: "assistant", content: [{ type: "text", text }] } }]);
  const row = () => taskInfoOf(tasks.get(id)!).row;
  const sent: unknown[] = [];
  /** In steps: a timer set by another one is due after it. */
  const pass = (ms: number) => {
    for (let left = ms; left > 0; left -= 100) t.mock.timers.tick(100);
  };
  watch.sync();
  watch.watch((_user, list) => sent.push(taskInfoOf(list.find((task) => task.id === id)!).row));
  running.add(id);
  watch.turnStarted(id);
  assert.deepEqual(row(), { word: "running" }, "nothing said yet, and never stopped");

  says("The cause is **found**.\nNow the fix.");
  watch.stored({ id, kind: "session" }, [person("Hurry")]);
  watch.stored({ id, kind: "session" }, [
    { type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: "b", name: "bash", arguments: {} }] } },
  ]);
  assert.deepEqual(row(), { line: "The cause is found. Now the fix." });
  pass(500);
  assert.deepEqual(sent, [{ line: "The cause is found. Now the fix." }]);
  for (const step of ["Tests pass.", "Pushing.", "PR #12 is open."]) says(step);
  pass(1_000);
  assert.equal(sent.length, 1, "a session that talks a lot does not send every device its list each time");
  pass(15_000);
  assert.deepEqual(sent.slice(1), [{ line: "PR #12 is open." }]);

  // Stopped, its row is not its last words any more; at work again, they are those of the new turn.
  add(id, person("Go"), said("Done."));
  running.delete(id);
  tasks.standingRead(id, { summary: "PR #12 is open; the docs are still to do." });
  watch.turnEnded(id);
  assert.deepEqual(row(), { line: "PR #12 is open; the docs are still to do." });
  running.add(id);
  watch.turnStarted(id);
  assert.deepEqual(row(), { line: "PR #12 is open; the docs are still to do." });

  // A queued message began the next turn before this one was seen to stop: nothing of this one is taken for that one's.
  says("The docs are done.");
  tasks.update(id, { summary: "All done", waitingOn: "Dana" }, "session");
  watch.turnEnded(id);
  assert.deepEqual([row(), tasks.unsaid(id), tasks.stoodBefore(id)], [{ line: "All done" }, true, { stands: "others", line: "Dana" }]);
  watch.stop();
  store.close();
});

test("a follow-up about a quiet task shows on it, with when it looks next, until it is over", () => {
  const { tasks, watch, session, store } = setup("task-followed");
  const id = session(TEST_MAIN);
  const next = Date.now() + 86_400_000;
  const input = { userId: TEST_USER, id: "look", name: "Dana's answer", kind: "watch" as const, runAt: next, prompt: "look" };
  store.upsertSchedule({ ...validateScheduleInput(input), userId: TEST_USER });
  assert.equal(tasks.get(id)?.status.activity, undefined);
  store.setScheduleTask("look", id);
  assert.deepEqual([tasks.get(id)?.status.activity, tasks.get(id)?.status.nextCheck], ["watching", next]);
  store.disableTaskSchedules(id);
  assert.equal(tasks.get(id)?.status.activity, undefined);
  watch.stop();
  store.close();
});

test("a session an assistant opens is a task on its list; one goal, one task", async () => {
  const { home, tasks, call, main, biscuit, created, store, watch } = setup("task-sessions");
  for (const title of ["app", "docs"]) await saveProject(home, { userId: TEST_USER, title, folders: [home.root] });
  const first = await call<{ id: string }>(biscuit, "create_task", {
    project: "app",
    title: "Fix login",
    message: "Fix the login crash. Then open a PR.",
  });
  const task = tasks.get(first.id)!;
  assert.deepEqual([task.title, task.summary, task.list, task.projectId], ["Fix login", "", biscuit.id, "app"]);

  // Looking first: the project's open tasks, and only those (not another project's, not a finished one).
  const old = await call<{ id: string }>(biscuit, "create_task", { project: "app", title: "Old", message: "Something else.", separate: true });
  tasks.close(old.id, "person");
  await call(biscuit, "create_task", { project: "docs", title: "Elsewhere", message: "Fix typos." });
  const looked = await call<{ tasks: { id: string; title: string; attention: string; reason: string }[] }>(biscuit, "list_tasks", { project: "app" });
  assert.deepEqual(
    looked.tasks.map((t) => [t.id, t.title, t.attention, t.reason]),
    [[first.id, "Fix login", "quiet", "idle"]],
  );
  assert.deepEqual((await call<{ tasks: unknown[] }>(biscuit, "list_tasks", { project: "nowhere" })).tasks, []);

  // Another session in the same project without a look: refused once, with the open ones to carry on instead.
  const before = created.length;
  await assert.rejects(
    () => call(biscuit, "create_task", { project: "app", title: "Fix CI", message: "CI is red on the login PR." }),
    new RegExp(`open tasks in this project: ${first.id} "Fix login" \\(quiet: idle\\)[\\s\\S]*send_to_task[\\s\\S]*separate: true`),
  );
  assert.equal(created.length, before);
  // A separate goal in the same project; another assistant's list, or no project: nothing to be unsure about.
  const dark = await call<{ id: string }>(biscuit, "create_task", { project: "app", title: "Dark mode", message: "Add dark mode.", separate: true });
  assert.notEqual(dark.id, first.id);
  await call(main, "create_task", { project: "app", title: "Mine", message: "Something of Gooko's own." });
  await call(biscuit, "create_task", { title: "Look", message: "Read the logs." });
  watch.stop();
  store.close();
});

test("a session started from what waited takes it off, with where it came from; one it cannot reach is refused first", async () => {
  const { tasks, call, main, biscuit, created, store, watch } = setup("task-from-suggestion");
  const { id } = await call<{ id: string }>(biscuit, "suggest_task", {
    title: "Answer Dana",
    noticed: "She asked twice",
    source: { link: "https://github.com/acme/app/issues/12" },
  });
  const open = (row: typeof main, suggestion: string) =>
    call<{ id: string }>(row, "create_task", { title: "Answer Dana", message: "Draft the answer.", suggestion });
  const own = await call<{ id: string }>(main, "suggest_task", { title: "Gooko's own" });
  await assert.rejects(() => open(biscuit, own.id), zhError(/没有这条待开始的建议/));
  await assert.rejects(() => open(biscuit, "sug_nope"), zhError(/没有这条待开始的建议/));
  assert.equal(created.length, 0);
  // Their Gooko reaches an assistant's list.
  const { id: session } = await open(main, id);
  assert.deepEqual([store.suggestions.get(id)?.state, store.suggestions.get(id)?.taskId], ["added", session]);
  assert.equal(tasks.get(session)?.sourceKey, "github:acme/app#12");
  await assert.rejects(() => open(main, id), zhError(/没有这条待开始的建议/));
  watch.stop();
  store.close();
});

test("what of a call does not reach the task is said, so the assistant does not take it for written", async () => {
  const { tasks, call, biscuit, session, store, watch } = setup("task-left-out");
  const id = session(biscuit.id, { title: "询价" });
  const noted = async (fields: Record<string, unknown>) => (await call<{ note?: string }>(biscuit, "update_task", { id, ...fields })).note ?? "";
  assert.match(await noted({ needs_text: "Which of the two?" }), /needs_text/);
  assert.match(await noted({ done_note: "Both offers compared." }), /done_note/);
  assert.match(await noted({ resources: [{ name: "Offer", link: "notes/offer.md" }] }), /the link of "Offer"/);
  assert.match(await noted({ ready_to_close: true, waiting_on: "Dana" }), /waiting_on .*ready_to_close was written/);
  assert.notEqual(await noted({}), "");
  // Everything of it stands there: nothing to say.
  assert.equal(await noted({ needs_you: "input", needs_text: "Which of the two?", resources: [{ name: "Offer", link: "https://acme.example/offer" }] }), "");
  assert.equal(await noted({ list: "biscuit" }), "");
  // Finished: a mark on it would show nowhere, and nobody would come back to what it waits on.
  tasks.close(id, "owner");
  const finished = await noted({ waiting_on: "Dana" });
  assert.match(finished, /finished/);
  assert.doesNotMatch(finished, /says what it waits on/);
  assert.equal(tasks.get(id)?.waitingOn, null);
  watch.stop();
  store.close();
});

test("the task tools: lists, marks, and closing only on the person's word", async () => {
  const { running, tasks, call, main, biscuit, session, add, store, watch } = setup("task-tools");
  const own = session(main.id, { title: "续签 TLS 证书" });
  const quote = session(biscuit.id, { title: "询价" });
  type Said = { task: { id: string; attention: string; waiting_on?: string; park_note?: string; park_until?: string }; note?: string };
  const waits = await call<Said>(biscuit, "update_task", { id: quote, waiting_on: "等 Dana 的报价" });
  assert.deepEqual([waits.task.id, waits.task.attention, waits.task.waiting_on], [quote, "quiet", "等 Dana 的报价"]);
  assert.match(waits.note ?? "", /follow-up \(save_schedule kind 'watch'\)/);
  // Set aside for its person only when they say so, in a turn their message started, and until a time.
  const later = { id: quote, waiting_on: "等 Dana 的报价", later_until: "2099-01-05T09:00:00+08:00" };
  await assert.rejects(() => call(biscuit, "update_task", later), zhError(/^只有本人能把任务放到「稍后」/));
  assert.equal(tasks.get(quote)?.status.attention, "quiet");
  add(biscuit.id, person("询价先放着，下周一再说"));
  await assert.rejects(() => call(biscuit, "update_task", { ...later, later_until: "next week" }), /later_until is a time/);
  // A refused call changes nothing; one that goes through keeps the to-do, to come back with it.
  tasks.update(quote, { needsKind: "review", needsText: "看看报价" });
  await assert.rejects(() => call(biscuit, "update_task", { ...later, title: "改名", later_until: "2020-01-05T09:00:00Z" }), zhError(/还没到的时间/));
  assert.deepEqual([tasks.get(quote)?.status.line, tasks.get(quote)?.title === "改名"], ["看看报价", false]);
  const aside = await call<Said>(biscuit, "update_task", later);
  assert.deepEqual([tasks.get(quote)?.needsText, tasks.get(quote)?.waitingOn], ["看看报价", null]);
  assert.deepEqual(
    [aside.task.attention, aside.task.park_note, aside.task.park_until, aside.note],
    ["parked", "等 Dana 的报价", "2099-01-05T01:00:00.000Z", undefined],
  );
  await assert.rejects(() => call(main, "update_task", { title: "x" }), zhError(/没有这个任务/));
  // Ready to close takes the wait off, so nothing is said about watching for an answer.
  const both = await call<{ task: { attention: string; reason: string }; note?: string }>(biscuit, "update_task", {
    id: quote,
    waiting_on: "Dana",
    ready_to_close: true,
    done_note: "好了",
  });
  assert.deepEqual([both.task.attention, both.task.reason], ["yours", "ready"]);
  assert.doesNotMatch(both.note ?? "", /save_schedule/, "nothing waits: no follow-up to set up");

  // Gooko sees every assistant's list, by the assistant's name; an assistant sees its own.
  type Listed = { tasks: { id: string; list?: string }[] };
  const all = await call<Listed>(main, "list_tasks");
  assert.deepEqual(
    all.tasks.map((t) => [t.id, t.list]).sort(),
    [
      [own, "Gooko"],
      [quote, "Biscuit"],
    ].sort(),
  );
  assert.deepEqual(
    (await call<Listed>(main, "list_tasks", { list: "mine" })).tasks.map((t) => t.id),
    [own],
  );
  assert.deepEqual(
    (await call<Listed>(biscuit, "list_tasks")).tasks.map((t) => [t.id, t.list]),
    [[quote, undefined]],
  );
  // Gooko reaches another assistant's task and moves one; an assistant keeps to its own list.
  assert.equal((await call<{ task: { reason: string } }>(main, "update_task", { id: quote, ready_to_close: false })).task.reason, "idle");
  await assert.rejects(() => call(biscuit, "update_task", { id: own, title: "x" }), zhError(/别的助手的列表/));
  await assert.rejects(() => call(biscuit, "update_task", { id: quote, list: "main" }), zhError(/只有 Gooko/));
  // By the name its own list goes by, whatever the case.
  await call(main, "update_task", { id: quote, list: "gooko" });
  assert.equal(tasks.get(quote)?.list, main.id);
  await assert.rejects(() => call(main, "update_task", { id: quote, list: "nobody" }), zhError(/没有这个助手/));
  await call(main, "update_task", { id: quote, list: "biscuit" });
  assert.equal(tasks.get(quote)?.list, biscuit.id);
  // Whom its results go to is another thing: Gooko writing into it does not move it to Gooko's list.
  store.setOwnerConversation(quote, main.id);
  assert.equal(tasks.get(quote)?.list, biscuit.id);
  store.setOwnerConversation(quote, biscuit.id);
  // A routine reads the list of the conversation it runs for; one of their Gooko's reads every list.
  const run = (owner: string) => {
    const id = `run-${owner}`;
    store.upsertConversation({ id, kind: "run", cwd: "/", title: "routine", userId: TEST_USER, ownerConversation: owner });
    return store.conversation(id)!;
  };
  assert.deepEqual(
    (await call<Listed>(run(biscuit.id), "list_tasks")).tasks.map((t) => t.id),
    [quote],
  );
  assert.equal((await call<Listed>(run(main.id), "list_tasks")).tasks.length, 2);

  // Closing: only in a turn their own message started, in the assistant's conversation or in the task's.
  await assert.rejects(() => call(main, "close_task", { id: quote }), zhError(/亲口说完成/));
  add(main.id, person("询价那个搞定了"));
  running.add(quote);
  await assert.rejects(() => call(main, "close_task", { id: quote }), zhError(/还在进行/));
  running.delete(quote);
  assert.equal((await call<{ closed: boolean }>(main, "close_task", { id: quote })).closed, true);
  assert.equal(tasks.get(quote)?.status.attention, "done");

  // A session keeps its own task, and nothing else of it.
  const report = session(biscuit.id, { title: "Report" });
  const row = store.conversation(report)!;
  const updated = await call<{ task: { attention: string; waiting_on: string; marked_by: string }; note: string }>(row, "update_own_task", {
    waiting_on: "Eve",
    title: "renamed",
    needs_you: "input",
  });
  // Its assistant reads who said so: the session, by itself here; told by their person once their message starts a turn.
  assert.deepEqual(
    [updated.task.attention, updated.task.waiting_on, updated.task.marked_by, tasks.get(report)?.title],
    ["quiet", "Eve", "its session", "Report"],
  );
  assert.match(updated.note, /say so in your reply/);
  await assert.rejects(() => call(row, "close_task"), zhError(/亲口说完成/));
  add(report, person("可以了，关掉吧"));
  assert.match(
    (await call<{ task: { marked_by: string } }>(row, "update_own_task", { waiting_on: "卡在权限上" })).task.marked_by,
    /your person's own message started there/,
  );
  assert.equal((await call<{ closed: boolean }>(row, "close_task")).closed, true);
  // Closed in its session, the session stays as it is.
  assert.deepEqual([tasks.get(report)?.status.attention, store.conversation(report)?.status], ["done", "ready"]);
  await assert.rejects(() => call(row, "update_task", { id: report, title: "x" }), /only for Gooko's assistants/);
  watch.stop();
  store.close();
});

test("a task that newly needs its person is notified once; a session about to wake its assistant is not", async () => {
  const { home, tasks, watch, sent, running, session, add, store, biscuit } = setup("task-notify");
  const id = session(biscuit.id);
  const task = tasks.update(id, { title: "修登录" });
  running.add(id);
  watch.sync();
  assert.equal(sent.length, 0, "the first look only takes stock");

  // It stops on its to-do line: something to look at.
  running.delete(id);
  add(id, person("修一下"), said("修好了。", { todo: "看看 PR" }));
  watch.turnEnded(id);
  watch.sync();
  watch.sync();
  assert.deepEqual(
    sent.map((e) => [e.conversationId, e.conversationKind, e.title, e.body, e.kind]),
    // Why first, as the task list words it, then its line.
    [[id, "session", "修登录", "Ready to review: 看看 PR", "reply"]],
  );
  // A message taken in while nothing runs yet clears nothing; the turn's start does (a message queued behind a running
  // turn must not wipe what that turn is about to conclude).
  tasks.update(task.id, { waitingOn: "Dana" });
  watch.listChanged([{ id, kind: "session", running: false }]);
  assert.equal(tasks.get(task.id)?.waitingOn, "Dana");
  // Its person answers; while it runs nothing is said. Its own question is the turn's notification already (push/triggers).
  running.add(id);
  watch.listChanged([{ id, kind: "session", running: true }]);
  assert.equal(tasks.get(task.id)?.waitingOn, null);
  watch.sync();
  running.delete(id);
  add(id, person("好"), asked("**合并** ![图](/tmp/a.png) 吗？"));
  watch.sync();
  assert.equal(sent.length, 1);
  assert.deepEqual([tasks.get(task.id)?.status.reason, tasks.get(task.id)?.status.line], ["question", "合并 图 吗？"]);

  // The pull request is merged while it sits idle: finished, without a sound.
  add(id, person("合并"), said("合并了。"));
  store.prs.record(id, { number: 9, url: "https://example.com/pr/9", state: "MERGED", draft: false, endedAt: Date.now() + 1000 }, "worked");
  watch.sync();
  watch.sync();
  assert.deepEqual([tasks.get(task.id)?.status.reason, tasks.get(task.id)?.status.line, sent.length], ["done", "PR #9 merged", 1]);

  // An error stops it: said. Waiting on someone else: not.
  watch.turnStarted(id);
  add(id, person("再改一处"), said("", { stopReason: "error", errorMessage: "overloaded" }));
  watch.sync();
  assert.deepEqual([tasks.get(task.id)?.status.reason, sent.length], ["failed", 2]);
  watch.turnStarted(id);
  add(id, person("继续"), said("发给 Dana 了，等她回。"));
  tasks.update(task.id, { waitingOn: "Dana" });
  watch.sync();
  assert.deepEqual([tasks.get(task.id)?.status.line, sent.length], ["Dana", 2]);

  // A session that reports back to its assistant: its settling leaves a note there (by then the row's follow-up flag
  // is already off), and the assistant's reply is the one notification.
  const back = session(biscuit.id, { followUp: true });
  const other = tasks.update(back, { title: "查日志" });
  running.add(back);
  watch.listChanged([{ id: back, kind: "session", running: true }]);
  watch.sync();
  running.delete(back);
  add(back, person("查"), said("查完了。", { todo: "看结论" }));
  watch.turnEnded(back);
  store.setFollowUp(back, false);
  store.addNote(biscuit.id, "session finished", back, "action");
  watch.listChanged([{ id: back, kind: "session", running: false }]);
  watch.sync();
  assert.deepEqual([tasks.get(other.id)?.status.reason, sent.length], ["todo", 2]);
  // Its person then talks to it directly: from its next stop on it is theirs to hear about again.
  running.add(back);
  watch.listChanged([{ id: back, kind: "session", running: true }]);
  watch.sync();
  running.delete(back);
  store.markNotesDelivered(store.claimNotes(biscuit.id).map((note) => note.id));
  add(back, person("再查一下昨天的"), said("也查了。", { todo: "看新结论" }));
  watch.turnEnded(back);
  watch.listChanged([{ id: back, kind: "session", running: false }]);
  watch.sync();
  assert.deepEqual([sent.length, sent.at(-1)?.body], [3, "Ready to review: 看新结论"]);

  // With "hear from sessions" switched off, a session's task says nothing.
  savePersonSettings(home, TEST_USER, { push: { ...loadPersonSettings(home, TEST_USER).push, sessionAskUser: false } });
  running.add(back);
  watch.listChanged([{ id: back, kind: "session", running: true }]);
  watch.sync();
  running.delete(back);
  add(back, person("还有吗"), said("没有了。", { todo: "确认一下" }));
  watch.turnEnded(back);
  watch.listChanged([{ id: back, kind: "session", running: false }]);
  watch.sync();
  assert.deepEqual([tasks.get(other.id)?.status.line, sent.length], ["确认一下", 3]);
  watch.stop();
  store.close();
});

test("a session for work that is not code: the assistant's memory to read, a result that stands by itself", async () => {
  const { home, store, session, biscuit, work, watch } = setup("task-launch");
  const memory = join(assistantDir(home, TEST_USER, work.id), "memory");
  mkdirSync(memory, { recursive: true });
  writeFileSync(join(memory, "weekly-report.md"), "# 周报口径\n\n- 2026-12-01 只统计付费用户\n");
  const ctx = { home, store, activeRunSchedule: () => undefined, sessionPort: () => undefined };

  const task = await buildLaunch(ctx, store.conversation(session(biscuit.id))!);
  assert.match(task.appendSystemPrompt, /^You are running inside Gooko as a task session: Biscuit handed you one piece of work/);
  assert.match(task.appendSystemPrompt, /a scratch folder of this session; not a project/);
  assert.match(task.appendSystemPrompt, /a report for Biscuit/);
  assert.match(
    task.appendSystemPrompt,
    new RegExp(`<gooko-memory>\\nFiles in Biscuit's memory/ at ${memory}[^\\n]*not yours to change[^\\n]*\\n[\\s\\S]*周报口径`),
  );
  assert.doesNotMatch(task.appendSystemPrompt, /device-testing|coding session/);
  assert.equal(task.env?.GOOKO_TASK_SESSION, "1");
  assert.match(PREAMBLES.task ?? "", /handed a piece of work/);

  // One their person opened themselves, with no project: the same, but nobody to report to.
  store.upsertConversation({
    id: "own-scratch",
    kind: "session",
    cwd: home.root,
    title: "mine",
    userId: TEST_USER,
    origin: "owner",
    ownerConversation: TEST_MAIN,
  });
  const own = await buildLaunch(ctx, store.conversation("own-scratch")!);
  assert.match(own.appendSystemPrompt, /^You are running inside Gooko as a task session: your person opened it/);
  assert.match(own.appendSystemPrompt, /<gooko-memory>\nFiles in Gooko's memory\//);
  assert.doesNotMatch(own.appendSystemPrompt, /opened this session|your report, to/);
  assert.match(
    own.appendSystemPrompt,
    /<gooko-assistants>\n[^\n]*\n- main \(Gooko\)[^\n]*\n(?:- [^\n]*\n)*- [^\n]*\(Biscuit\)/,
    "whom it can pass something on to",
  );
  assert.equal(own.env?.GOOKO_TASK_SESSION, "1");
  // Told to commit what it finished only on a branch of its own: elsewhere a commit could take in the person's changes.
  assert.doesNotMatch(own.appendSystemPrompt, /commit it on/);
  store.upsertConversation({
    id: "own-worktree",
    kind: "session",
    cwd: home.root,
    title: "mine",
    userId: TEST_USER,
    origin: "owner",
    ownerConversation: TEST_MAIN,
    branch: "gooko/fix-login",
  });
  const worktree = await buildLaunch(ctx, store.conversation("own-worktree")!);
  assert.match(worktree.appendSystemPrompt, /commit it on gooko\/fix-login before you report, unless your person said not to commit/);
  watch.stop();
  store.close();
});

test("a session on a project: one an assistant opened reports to it, one its person opened does not, and it has no memory/ to write to", async () => {
  const { home, store, biscuit, watch } = setup("task-launch-code");
  const project = await saveProject(home, { userId: TEST_USER, title: "app", folders: [home.root] });
  const ctx = { home, store, activeRunSchedule: () => undefined, sessionPort: () => undefined };
  const prompt = async (id: string, by: { readonly origin: "gooko" | "owner"; readonly ownerConversation: string }) => {
    store.upsertConversation({ id, kind: "session", cwd: home.root, title: "Fix login", userId: TEST_USER, project, ...by });
    return (await buildLaunch(ctx, store.conversation(id)!)).appendSystemPrompt;
  };
  const handed = await prompt("handed", { origin: "gooko", ownerConversation: biscuit.id });
  const own = await prompt("own", { origin: "owner", ownerConversation: TEST_MAIN });
  assert.match(handed, /a report for Biscuit/);
  assert.doesNotMatch(own, /report for/);
  for (const text of [handed, own]) assert.doesNotMatch(text, /your own memory\/|notes in memory\//);
  watch.stop();
  store.close();
});

test("a person who turned suggestions off gets the ones they asked for, and a routine's finding without one", async () => {
  const { store, home, call, main, noted } = setup("task-suggestions-off");
  savePersonSettings(home, TEST_USER, { switches: { suggestions: false } });
  store.upsertConversation({ id: "run-1", kind: "run", cwd: home.root, title: "Chat watch", userId: TEST_USER, ownerConversation: main.id });
  const run = store.conversation("run-1")!;

  for (const row of [main, run]) {
    const refused = await call<{ suggested: boolean; reason: string }>(row, "suggest_task", { title: "Tidy the release notes" });
    assert.equal(refused.suggested, false);
    assert.match(refused.reason, /turned off suggestions/);
  }
  const told = await call<{ notified: boolean; suggestion: { suggested: boolean } }>(run, "notify_user", {
    title: "The site is down",
    body: "Since 9:10.",
    suggestion: { title: "Bring the site back" },
  });
  assert.deepEqual([told.notified, told.suggestion.suggested, noted.length], [true, false, 1]);

  await call(main, "suggest_task", { title: "Renew the domain", asked_by_person: true });
  assert.deepEqual(
    store.suggestions.waiting(TEST_USER).map((s) => s.title),
    ["Renew the domain"],
  );
});

test("suggestions through the tools: hung out by a routine or an assistant, taken back by the one that hung them, answered by a task", async () => {
  const { store, call, main, biscuit, tasks, noted } = setup("task-suggest-tools");
  const run = (id: string, owner: string) => {
    store.upsertConversation({ id, kind: "run", cwd: scratch(id), title: "Chat watch", userId: TEST_USER, ownerConversation: owner });
    return store.conversation(id)!;
  };
  const watchRun = run("run-1", biscuit.id);

  // A routine's suggestion goes on the list of the conversation it runs for, with one key for its source.
  const hung = await call<{ suggested: boolean; id: string }>(watchRun, "suggest_task", {
    title: "Answer Dana about the invoice",
    why: "She asked twice",
    noticed: "Two messages in #finance since Monday",
    plan: "1. Read the thread\n2. Draft a reply",
    source: { link: "https://acme.slack.com/archives/C0AB12CD/p1765432100123456" },
    source_updated_at: "2026-12-10T09:00:00Z",
  });
  assert.equal(hung.suggested, true);
  const row = store.suggestions.get(hung.id)!;
  assert.deepEqual(
    [row.list, row.sourceKind, row.sourceKey, row.sourceApp, row.sourceUpdatedAt],
    [biscuit.id, "routine", "slack:C0AB12CD:1765432100.123456", "slack", Date.parse("2026-12-10T09:00:00Z")],
  );
  // The same message found again, written another way: the waiting one is updated, nothing is added.
  const again = await call<{ suggested: boolean; id: string; note: string }>(watchRun, "suggest_task", {
    title: "Reply to Dana (invoice)",
    source: { app: "slack", id: "C0AB12CD/1765432100.123456" },
  });
  assert.deepEqual([again.id, store.suggestions.waiting(TEST_USER).length], [hung.id, 1]);
  assert.match(again.note, /already waiting/);
  await assert.rejects(() => call(watchRun, "suggest_task", { why: "no title" }), /title is required/);

  // Read with the list: the assistant sees what waits on its list; their Gooko sees every list's.
  const listed = await call<{ tasks: unknown[]; suggestions?: { id: string; title: string; source: string; waiting_days: number }[] }>(biscuit, "list_tasks", {
    suggestions: true,
  });
  assert.deepEqual(
    listed.suggestions?.map((s) => [s.id, s.title, s.source, s.waiting_days]),
    [[hung.id, "Reply to Dana (invoice)", "https://acme.slack.com/archives/C0AB12CD/p1765432100123456", 0]],
  );
  assert.equal((await call<{ suggestions?: unknown[] }>(biscuit, "list_tasks")).suggestions, undefined);
  assert.equal((await call<{ suggestions?: unknown[] }>(main, "list_tasks", { suggestions: true })).suggestions?.length, 1);
  assert.deepEqual((await call<{ suggestions?: unknown[] }>(main, "list_tasks", { suggestions: true, list: "mine" })).suggestions, []);

  // An assistant's own suggestion, in a conversation; another assistant's list is not its to take from.
  const idea = await call<{ id: string }>(main, "suggest_task", { title: "Tidy the release notes" });
  assert.deepEqual([store.suggestions.get(idea.id)?.list, store.suggestions.get(idea.id)?.sourceKind], [main.id, "conversation"]);
  await assert.rejects(() => call(biscuit, "dismiss_suggestion", { id: idea.id }), zhError(/没有这条建议/));
  await assert.rejects(() => call(main, "dismiss_suggestion", { id: "sug_nope" }), zhError(/没有这条建议/));
  // What the person asked to note is not a routine's to take off.
  const asked = store.suggestions.suggest({ userId: TEST_USER, list: biscuit.id, title: "Renew the domain", asked: true, sourceKind: "conversation" });
  assert.ok("suggestion" in asked);
  assert.equal((await call<{ withdrawn: boolean }>(watchRun, "dismiss_suggestion", { id: asked.suggestion.id })).withdrawn, false);
  store.suggestions.dismiss(asked.suggestion.id);
  // Taken back by the one that hung it out: not the person's no, so its source may be suggested again.
  assert.deepEqual(await call(watchRun, "dismiss_suggestion", { id: hung.id }), { withdrawn: true });
  assert.equal(store.suggestions.get(hung.id)?.state, "withdrawn");
  assert.match((await call<{ note: string }>(watchRun, "dismiss_suggestion", { id: hung.id })).note, /no longer waiting \(withdrawn\)/);
  const back = await call<{ suggested: boolean; id: string }>(watchRun, "suggest_task", {
    title: "Answer Dana",
    source: { app: "slack", id: "C0AB12CD/1765432100.123456" },
  });
  assert.equal(back.suggested, true);

  // A session started on it in a conversation answers it, and from then on the source is a task.
  const made = await call<{ id: string }>(biscuit, "create_task", { title: "Reply to Dana", message: "Draft a reply.", suggestion: back.id });
  assert.deepEqual([store.suggestions.get(back.id)?.state, store.suggestions.get(back.id)?.taskId], ["added", made.id]);
  assert.equal(tasks.get(made.id)?.sourceKey, "slack:C0AB12CD:1765432100.123456");
  const refused = await call<{ suggested: boolean; reason: string }>(watchRun, "suggest_task", {
    title: "Answer Dana",
    source: { app: "slack", id: "C0AB12CD/1765432100.123456" },
  });
  assert.deepEqual([refused.suggested, refused.reason.includes(made.id)], [false, true]);

  // Work in another assistant's area, found by Gooko's routine: it waits on that assistant's list, so starting it is
  // that assistant's session. One that already waited on Gooko's own list goes over; nobody else may name a list.
  const gookoRun = run("run-area", main.id);
  const source = { link: "https://github.com/acme/app/issues/77" };
  const first = await call<{ id: string }>(gookoRun, "suggest_task", { title: "Fix the crash", source });
  assert.equal(store.suggestions.get(first.id)?.list, main.id);
  const moved = await call<{ id: string }>(gookoRun, "suggest_task", { title: "Fix the crash", source, list: "Biscuit" });
  assert.deepEqual([moved.id, store.suggestions.get(moved.id)?.list], [first.id, biscuit.id]);
  // Said again without naming anyone, it stays theirs.
  await call(gookoRun, "suggest_task", { title: "Fix the crash", source });
  assert.equal(store.suggestions.get(first.id)?.list, biscuit.id);
  const beside = await call<{ suggestion: { id: string } }>(gookoRun, "notify_user", {
    title: "Export fails",
    body: "Since this morning.",
    suggestion: { title: "Look into the failing export", list: "Biscuit" },
  });
  assert.equal(store.suggestions.get(beside.suggestion.id)?.list, biscuit.id);
  await assert.rejects(() => call(watchRun, "suggest_task", { title: "Plan the trip", list: "main" }), zhError(/只有 Gooko 能把建议/));
  await assert.rejects(() => call(gookoRun, "suggest_task", { title: "Plan the trip", list: "Nobody" }));

  // A finding that comes with work: the notification goes out, and the work is hung out beside it.
  const told = await call<{ notified: boolean; suggestion: { suggested: boolean; id: string } }>(run("run-2", main.id), "notify_user", {
    title: "Deploy failed twice",
    body: "The nightly deploy failed on two runs.",
    suggestion: { title: "Look into the failing nightly deploy", source: { link: "https://github.com/acme/app/issues/31" } },
  });
  assert.deepEqual([told.notified, told.suggestion.suggested], [true, true]);
  // The note names its routine beside its text (for the person's apps), not inside it.
  assert.deepEqual(noted.at(-1), {
    to: main.id,
    subject: "run-2",
    text: "Deploy failed twice\nThe nightly deploy failed on two runs.",
    details: { kind: "routine", routine: "Chat watch", suggestionId: told.suggestion.id },
  });
  assert.deepEqual([store.suggestions.get(told.suggestion.id)?.sourceKey, store.suggestions.get(told.suggestion.id)?.list], ["github:acme/app#31", main.id]);
  // A suggestion that cannot be read does not keep the finding from going out.
  const bare = await call<{ notified: boolean; suggestion: { suggested: boolean; reason: string } }>(run("run-3", main.id), "notify_user", {
    title: "Disk almost full",
    body: "92% used.",
    suggestion: { why: "no title given" },
  });
  assert.deepEqual([bare.notified, bare.suggestion.suggested, bare.suggestion.reason], [true, false, "title is required"]);
  // A call refused for something else (no headline) writes nothing: sent again, it does not meet its own suggestion.
  const before = store.suggestions.waiting(TEST_USER).length;
  await assert.rejects(
    () => call(run("run-4", main.id), "notify_user", { body: "No title.", suggestion: { title: "Write the missing headline" } }),
    /title is required/,
  );
  await assert.rejects(
    () => call(run("run-5", main.id), "notify_user", { title: "Now", body: "At once.", time_sensitive: true, suggestion: { title: "Look at it at once" } }),
    /reason is required/,
  );
  assert.equal(store.suggestions.waiting(TEST_USER).length, before);
});

test("what else tells the person: an assistant's question on a task, a turn that stops where the last did, a result on its way, the first change after a start", async () => {
  const { home, tasks, watch, sent, running, session, add, store, host, biscuit } = setup("task-notify-more");
  noteClientLanguage(store, TEST_USER, "zh-CN");
  const stopTurn = (id: string, ...entries: Record<string, unknown>[]) => {
    running.add(id);
    watch.listChanged([{ id, kind: "session", running: true }]);
    watch.sync();
    running.delete(id);
    add(id, ...entries);
    watch.listChanged([{ id, kind: "session", running: false }]);
  };

  // Its assistant writes a question on a task whose session sits idle: no card in the session says it, so this does.
  const idle = session(biscuit.id);
  const asking = tasks.update(idle, { title: "选方案" });
  add(idle, person("看看"), said("看了。"));
  watch.sync();
  tasks.update(asking.id, { needsKind: "input", needsText: "A 还是 B？" });
  watch.sync();
  assert.deepEqual([sent.length, sent.at(-1)?.body, sent.at(-1)?.conversationId], [1, "等你回答：A 还是 B？", idle]);

  // It fails, runs again and fails again before anyone looked: stopped both times, and said both times.
  const flaky = session(biscuit.id);
  const failing = tasks.update(flaky, { title: "同步数据" });
  stopTurn(flaky, person("跑"), said("", { stopReason: "error", errorMessage: "429" }));
  watch.sync();
  assert.deepEqual([tasks.get(failing.id)?.status.reason, sent.length], ["failed", 2]);
  stopTurn(flaky, person("再跑"), said("", { stopReason: "error", errorMessage: "429 again" }));
  watch.sync();
  watch.sync();
  assert.deepEqual([tasks.get(failing.id)?.status.reason, sent.length, sent.at(-1)?.body], ["failed", 3, "运行出错：429 again"]);
  // Idle again after a turn with nothing to say is no news.
  const calm = session(biscuit.id);
  tasks.update(calm, { title: "整理" });
  add(calm, person("整理"), said("好了。"));
  watch.sync();
  stopTurn(calm, person("再理一下"), said("也好了。"));
  watch.sync();
  assert.equal(sent.length, 3);

  // A session whose result goes back to its assistant: the note of it is written a moment after the session stops,
  // and one that failed while setting up never ran at all. Either way the assistant's reply is the one notification.
  const late = session(biscuit.id, { followUp: true });
  const reporting = tasks.update(late, { title: "查构建日志" });
  running.add(late);
  watch.listChanged([{ id: late, kind: "session", running: true }]);
  watch.sync();
  running.delete(late);
  add(late, person("查"), said("查完了。", { todo: "看结论" }));
  watch.turnEnded(late);
  watch.listChanged([{ id: late, kind: "session", running: false }]);
  store.addNote(biscuit.id, "session finished", late, "action");
  watch.sync();
  assert.deepEqual([tasks.get(reporting.id)?.status.reason, sent.length], ["todo", 3]);
  const broken = session(biscuit.id, { followUp: true });
  const never = tasks.update(broken, { title: "装依赖" });
  watch.sync();
  store.setStatus(broken, "failed");
  store.addNote(biscuit.id, "session setup failed", broken, "action");
  watch.sync();
  // No words of its own for what went wrong: said in the person's language, not in English.
  assert.deepEqual([tasks.get(never.id)?.status.reason, tasks.get(never.id)?.status.line, sent.length], ["failed", "初始化失败", 3]);

  // After a restart stock is taken at once: the first thing that then happens is news, if it is news at all (a merged
  // pull request only finishes its task; a question is said).
  const merged = session(biscuit.id);
  const shipping = tasks.update(merged, { title: "发版" });
  add(merged, person("发"), said("PR 开好了。"));
  const told: PushNotifyEvent[] = [];
  const restarted = new TaskWatch(home, store, host, (event) => told.push(event));
  restarted.prs = answered;
  store.prs.record(merged, { number: 7, url: "https://example.com/pr/7", state: "MERGED", draft: false, endedAt: Date.now() + 1000 }, "worked");
  restarted.sync();
  // The server's own words for it are in the person's language.
  assert.deepEqual([restarted.tasks.get(shipping.id)?.status.reason, restarted.tasks.get(shipping.id)?.status.line, told.length], ["done", "PR #7 已合并", 0]);
  restarted.turnStarted(merged);
  restarted.tasks.update(shipping.id, { needsKind: "input", needsText: "发哪个渠道？" });
  restarted.sync();
  assert.deepEqual([restarted.tasks.get(shipping.id)?.status.reason, told.map((e) => e.body)], ["question", ["等你回答：发哪个渠道？"]]);
  restarted.stop();
  watch.stop();
  store.close();
});

test("a task that waits for a command says which and since when; a server it keeps open neither runs it nor hides its reply", () => {
  const { store, watch, tasks, session, add } = setup("task-waits");
  const id = session(TEST_MAIN, { title: "发版" });
  watch.sync();
  add(id, person("发版"), said("开发服务器开着，页面可以看了。"));
  watch.turnEnded(id);
  store.setUnread(id, true);
  watch.commands = {
    waits: new Map(),
    list: () => [{ id: "job_1", state: "running", notify: "none", description: "开发服务器", startedAt: 1 } as JobRecord],
    awaited: () => false,
  };
  assert.equal(tasks.get(id)?.status.attention, "news");
  watch.commands = {
    waits: new Map(),
    list: () => [{ id: "job_2", state: "running", notify: "on_complete", description: "编译 iOS", startedAt: 5 } as JobRecord],
    awaited: () => true,
  };
  const { attention, activity, line, since } = tasks.get(id)!.status;
  assert.deepEqual({ attention, activity, line, since }, { attention: "running", activity: "jobs", line: "编译 iOS", since: 5 });
  watch.stop();
  store.close();
});

test("a task is at rest only when nothing runs in it, not a server it keeps open either, and no question of its waits", () => {
  const { store, watch, tasks, session, add, running } = setup("task-at-rest");
  const id = session(TEST_MAIN);
  watch.sync();
  add(id, person("go"), said("Done."));
  watch.turnEnded(id);
  const atRest = () => watch.atRest(store.conversation(id)!);
  assert.equal(atRest(), true);
  running.add(id);
  assert.equal(atRest(), false);
  running.delete(id);
  const server = { id: "job_1", state: "running", notify: "none", description: "Dev server", startedAt: 1 } as JobRecord;
  watch.commands = { waits: new Map(), list: () => [server], awaited: () => false };
  assert.equal(atRest(), false);
  watch.commands = { waits: new Map(), list: () => [], awaited: () => false };
  tasks.update(id, { needsKind: "review", needsText: "Look at it" });
  assert.equal(atRest(), true);
  tasks.update(id, { needsKind: "input", needsText: "Which one?" });
  assert.equal(atRest(), false);
  tasks.update(id, { needsKind: null });
  add(id, asked("Which one?"));
  assert.equal(atRest(), false);
  watch.stop();
  store.close();
});

test("a session whose first message was not sent has stopped on its person, until a message reaches it", () => {
  const { store, host, tasks, watch, sent, running } = setup("task-unsent");
  const id = "session-unsent";
  store.upsertConversation({ id, kind: "session", cwd: "/tmp", title: "发版", userId: TEST_USER, ownerConversation: TEST_MAIN, firstMessage: "发版" });
  watch.sync();
  // On its way, it is not lost.
  assert.deepEqual(sessionFactsOf(store, host, id), { phase: "idle" });
  store.markFirstUnsent(id);
  watch.sync();
  const { attention, reason, line } = tasks.get(id)!.status;
  assert.deepEqual({ attention, reason, line }, { attention: "blocked", reason: "failed", line: "The first message wasn’t sent" });
  assert.deepEqual(
    sent.map((event) => event.body),
    ["Stopped on an error: The first message wasn’t sent"],
  );
  // Sent again: it runs, and nothing is left to mark.
  store.clearFirstMessage(id);
  running.add(id);
  assert.equal(sessionFactsOf(store, host, id).phase, "running");
  running.delete(id);
  assert.deepEqual(sessionFactsOf(store, host, id), { phase: "idle" });
  watch.stop();
  store.close();
});

test("what a person asked to note is told apart, only from a conversation, and about a project of theirs", async () => {
  const { store, call, main, home, watch } = setup("task-noted");
  const repo = scratch("task-noted-repo");
  const project = await saveProject(home, { path: repo, userId: TEST_USER });
  const noted = await call<{ id: string }>(main, "suggest_task", { title: "续费域名", asked_by_person: true, project });
  assert.deepEqual([store.suggestions.get(noted.id)?.asked, store.suggestions.get(noted.id)?.projectId], [true, project]);
  const listed = await call<{ suggestions: { id: string; asked_by_person?: boolean; project?: string }[] }>(main, "list_tasks", { suggestions: true });
  assert.deepEqual(
    listed.suggestions.map((s) => [s.id, s.asked_by_person, s.project]),
    [[noted.id, true, project]],
  );
  await assert.rejects(() => call(main, "suggest_task", { title: "x", asked_by_person: true, project: "nope" }), zhError(/没有这个项目/));
  // A routine heard nobody ask.
  store.upsertConversation({ id: "run-1", kind: "run", cwd: "/", title: "Watch", userId: TEST_USER, ownerConversation: main.id });
  const own = await call<{ id: string }>(store.conversation("run-1")!, "suggest_task", { title: "看看账单", asked_by_person: true });
  assert.equal(store.suggestions.get(own.id)?.asked, false);
  watch.stop();
  store.close();
});

test("titles and links are checked", async () => {
  const { store, watch, call, main, session } = setup("task-guards");
  const id = session(main.id);
  // A title is whatever it says, the word "none" too.
  assert.equal((await call<{ task: { title: string } }>(main, "update_task", { id, title: "None" })).task.title, "None");
  // A link too long to be one is left out, the resource kept.
  const linked = await call<{ task: { resources: { name: string; link?: string }[] } }>(main, "update_task", {
    id,
    resources: [{ name: "doc", link: `https://example.com/${"a".repeat(2100)}` }],
  });
  assert.deepEqual(linked.task.resources, [{ kind: "other", name: "doc" }]);
  // Stopped before its database closes, as the server does: a look still due would fail and be logged in a later test.
  watch.stop();
  store.close();
});

test("the one list says what runs, on which branch and pull request, and answers a narrower question without hiding that there is more", async () => {
  const { store, tasks, watch, call, main, biscuit, session, info, running } = setup("task-list");
  type Row = { id: string; attention: string; running?: true; branch?: string; pr?: object; opened_by_person?: true; last_active: string };
  type Listed = { tasks: Row[]; left_out?: number };
  const list = (row: typeof main, input: Record<string, unknown> = {}) => call<Listed>(row, "list_tasks", input);
  const ids = async (row: typeof main, input: Record<string, unknown> = {}) => (await list(row, input)).tasks.map((t) => t.id).sort();
  const pull = { number: 7, url: "https://example.com/pr/7", state: "OPEN", draft: false, checks: "pass" } as const;
  const hour = 3_600_000;

  const waits = session(main.id);
  tasks.update(waits, { needsKind: "input", needsText: "A or B?" });
  info.set(waits, { origin: "owner", branch: "alice/pick", pr: prBadgeOf(pull) });
  const works = session(biscuit.id);
  // Set aside by its person, and at work meanwhile.
  tasks.park(works, Date.now() + 24 * hour);
  running.add(works);
  const quiet = session(biscuit.id);
  info.set(quiet, { updatedAt: Date.now() + 2 * hour });

  const all = await list(main);
  assert.equal(all.left_out, undefined);
  const { last_active, ...asked } = all.tasks.find((t) => t.id === waits)!;
  assert.ok(Date.parse(last_active) <= Date.now());
  assert.deepEqual(
    [asked.attention, asked.running, asked.branch, asked.pr, asked.opened_by_person],
    ["blocked", undefined, "alice/pick", { number: 7, url: pull.url, state: "OPEN", checks: "pass" }, true],
  );

  assert.deepEqual(await ids(main, { attention: ["blocked", "yours"] }), [waits]);
  const atWork = await list(main, { attention: ["running"] });
  assert.deepEqual([atWork.tasks.map((t) => [t.id, t.attention, t.running]), atWork.left_out], [[[works, "parked", true]], 2]);
  // Said in it since, though nothing about the task changed.
  assert.deepEqual(await ids(main, { active_since: new Date(Date.now() + hour).toISOString() }), [quiet]);
  assert.deepEqual(await list(main, { attention: ["done"] }), { tasks: [], left_out: 3 });
  // Finished ones are counted, and there when they are what is asked for.
  const done = session(main.id, { project: "app" });
  tasks.close(done, "person");
  assert.deepEqual([await ids(main), (await list(main)).left_out, await ids(main, { project: "app" })], [[waits, works, quiet].sort(), 1, []]);
  assert.deepEqual(await ids(main, { project: "app", attention: ["done"] }), [done]);

  // Short in the list, whole for the one looked at.
  const summary = "Where it stands, at length. ".repeat(12).trim();
  tasks.update(quiet, { summary, waitingOn: "Dana's review", resources: [{ kind: "doc", name: "Plan", link: "https://example.com/plan" }] });
  type Full = { summary: string; attention: string; line?: string; waiting_on: string; resources?: unknown[] };
  const short = (await list(main)).tasks.find((t) => t.id === quiet) as Row & Full;
  assert.ok(short.summary.length <= 101 && short.summary.startsWith("Where it stands"));
  assert.deepEqual([short.waiting_on, short.line, short.resources], ["Dana's review", undefined, undefined]);
  const full = await call<Full>(main, "get_task", { id: quiet });
  assert.deepEqual([full.summary, full.attention, full.waiting_on, full.resources?.length], [summary, "quiet", "Dana's review", 1]);

  // An assistant asks for every list by name; without it, and in its routines, its own.
  assert.deepEqual(await ids(biscuit), [works, quiet].sort());
  assert.deepEqual(await ids(biscuit, { list: "all", attention: ["blocked"] }), [waits]);
  store.upsertConversation({ id: "run-1", kind: "run", cwd: "/", title: "routine", userId: TEST_USER, ownerConversation: biscuit.id });
  assert.deepEqual(await ids(store.conversation("run-1")!, { list: "all", attention: ["blocked"] }), [waits]);

  // A filter it cannot read is refused, not taken as none.
  await assert.rejects(() => list(main, { attention: ["waiting"] }), /attention is a list of: blocked/);
  await assert.rejects(() => list(main, { active_since: "yesterday" }), /active_since is a time/);
  watch.stop();
  store.close();
});

test("each person's tasks and suggestions are their own through the tools too", async () => {
  const { store, tasks, watch, call, main, session, add } = setup("task-tools-people");
  const mine = session(main.id, { title: "我的事" });
  const hung = await call<{ id: string }>(main, "suggest_task", { title: "我的建议" });
  // Another person's Gooko, with a task and a suggestion of theirs.
  const other = store.accounts.createMember("Bob");
  const theirMain = `main_${other.id}`;
  store.upsertConversation({ id: theirMain, kind: "main", cwd: scratch("their-main"), title: "Gooko", userId: other.id, ownerConversation: theirMain });
  const theirs = store.conversation(theirMain)!;
  store.upsertConversation({ id: "s-bob", kind: "session", cwd: "/", title: "他的事", userId: other.id, ownerConversation: theirMain });
  // Even on their own word this turn.
  add(theirMain, person("都关掉"));
  assert.deepEqual(
    (await call<{ tasks: { title: string }[]; suggestions: unknown[] }>(theirs, "list_tasks", { suggestions: true })).tasks.map((t) => t.title),
    ["他的事"],
  );
  assert.deepEqual((await call<{ suggestions: unknown[] }>(theirs, "list_tasks", { suggestions: true })).suggestions, []);
  for (const [method, input] of [
    ["update_task", { id: mine, title: "改掉" }],
    ["close_task", { id: mine }],
  ] as const) {
    await assert.rejects(() => call(theirs, method, input), zhError(/没有这个任务/), method);
  }
  await assert.rejects(() => call(theirs, "dismiss_suggestion", { id: hung.id }), zhError(/没有这条建议/));
  await assert.rejects(() => call(theirs, "create_task", { title: "接别人的", message: "x", suggestion: hung.id }), zhError(/没有这条待开始的建议/));
  assert.deepEqual([tasks.get(mine)?.title, tasks.get(mine)?.doneAt, store.suggestions.get(hung.id)?.state], ["我的事", null, "waiting"]);
  // And the other way round.
  await assert.rejects(() => call(main, "update_task", { id: "s-bob", title: "改掉" }), zhError(/没有这个任务/));
  watch.stop();
  store.close();
});

test("a suggestion's routine shows across routines, and a routine's note carries the suggestion it came with", async () => {
  const { store, watch, call, main } = setup("task-suggestion-routine");
  for (const id of ["run-check", "run-brief"])
    store.upsertConversation({ id, kind: "run", cwd: scratch(id), title: id, userId: TEST_USER, ownerConversation: main.id });
  const notified = await call<{ notified: boolean; suggestion: { id: string } }>(store.conversation("run-check")!, "notify_user", {
    title: "CI broken",
    body: "Main branch CI failed.",
    suggestion: { title: "Investigate main CI", source: { link: "https://github.com/acme/app/issues/99" } },
  });
  assert.equal(notified.notified, true);
  // With an actual routineId (as activeRuns provides), from_routine is true even for another routine.
  store.suggestions.suggest({
    userId: TEST_USER,
    list: main.id,
    title: "Check PR #42",
    sourceKind: "routine",
    sourceKey: "github:acme/app#42",
    routineId: "daytime-check",
  });
  const { suggestions } = await call<{ suggestions: { id: string; title: string; from_routine?: boolean; from_this_routine?: boolean }[] }>(
    store.conversation("run-brief")!,
    "list_tasks",
    { suggestions: true },
  );
  assert.equal(suggestions.find((s) => s.id === notified.suggestion.id)?.from_routine, undefined);
  const pr = suggestions.find((s) => s.title === "Check PR #42");
  assert.deepEqual([pr?.from_routine, pr?.from_this_routine], [true, undefined]);
  watch.stop();
  store.close();
});

test("a park's time comes: back on its person's list and told once, not while its session runs; a park ends when its task needs them", async () => {
  const { tasks, watch, sent, running, session, add, store, biscuit } = setup("task-parks");
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
  const id = session(biscuit.id);
  const task = tasks.update(id, { title: "续费提醒" });
  add(id, person("提醒我续费"), said("好的。"));
  watch.sync();
  assert.equal(sent.length, 0, "the first look only takes stock");

  // Set aside by the person: nothing said for it, nor for taking it back.
  tasks.park(task.id, Date.now() + 60_000, "先放着");
  watch.sync();
  assert.deepEqual([tasks.get(task.id)?.status.attention, sent.length], ["parked", 0]);
  tasks.unpark(task.id);
  watch.sync();
  assert.equal(sent.length, 0);

  // Its time comes while its session runs: not said yet, and its park not ended yet.
  tasks.park(task.id, Date.now() + 20, "等财务确认金额");
  watch.sync();
  running.add(id);
  watch.listChanged([{ id, kind: "session", running: true }]);
  await wait(40);
  watch.sync();
  assert.deepEqual([sent.length, tasks.get(task.id)?.parkedAt !== null], [0, true]);
  // It stops: said once, the note its line, and it stays back on the list until the person acts.
  running.delete(id);
  add(id, said("还在等。"));
  watch.listChanged([{ id, kind: "session", running: false }]);
  watch.sync();
  watch.sync();
  assert.deepEqual(
    sent.map((e) => [e.conversationId, e.title, e.body]),
    [[id, "续费提醒", "Time’s up: 等财务确认金额"]],
  );
  assert.deepEqual([tasks.get(task.id)?.status.reason, tasks.get(task.id)?.status.line, tasks.get(task.id)?.parkedAt], ["woke", "等财务确认金额", null]);
  // The person writes in its session: answered.
  watch.personWrote(store.conversation(id)!, "财务确认了");
  assert.equal(tasks.get(task.id)?.wokeAt, null);

  // The watch looks by itself when a park's time comes (not at the next hourly look); a to-do on it is what comes back,
  // told once, as itself.
  add(id, said("草稿好了。", { todo: "看看草稿" }));
  watch.turnEnded(id);
  watch.sync();
  const told = sent.length;
  tasks.park(task.id, Date.now() + 30, "明天上午");
  await wait(600);
  assert.deepEqual([tasks.get(task.id)?.status.reason, tasks.get(task.id)?.parkedAt, sent.length], ["todo", null, told + 1]);
  assert.equal(sent.at(-1)?.body, "Time’s up: 看看草稿");
  watch.sync();
  assert.equal(sent.length, told + 1, "once");

  // A park of the person's own, and the session stops on a question meanwhile: the question shows, and the park ends
  // for good (answered, the task does not go back to being set aside).
  tasks.park(task.id, Date.now() + 60_000, "下周再说");
  watch.sync();
  add(id, person("继续"), asked("用哪个模板？"));
  watch.sync();
  assert.deepEqual([tasks.get(task.id)?.status.attention, tasks.get(task.id)?.parkedAt], ["blocked", null]);
  add(id, person("A"), said("用 A 了。"));
  watch.sync();
  assert.notEqual(tasks.get(task.id)?.status.attention, "parked");
  watch.stop();
  store.close();
});

test("tasks set aside until the same moment come back as one notification; a lone one and a question are told as their own", async () => {
  const { tasks, watch, sent, session, add, store, biscuit } = setup("task-parks-together");
  const ids = ["续费提醒", "发布说明", "整理相册", "换主题"].map((title) => {
    const id = session(biscuit.id);
    tasks.update(id, { title });
    add(id, person("提醒我"), title === "换主题" ? asked("用哪个主题？") : said("好的。"));
    return id;
  });
  const [first, second, third, asking] = ids as [string, string, string, string];
  watch.sync();
  sent.length = 0;
  const until = Date.now() + 20;
  tasks.park(first, until, "等财务");
  tasks.park(second, until);
  tasks.park(third, until + 100);
  tasks.park(asking, until);
  await new Promise((done) => setTimeout(done, 40));
  watch.sync();
  assert.deepEqual(
    sent.map((e) => [e.conversationId, e.kind, e.tasks?.map((task) => task.id).sort()]),
    [
      [asking, "ask_user", undefined],
      ["@inbox", "reply", [first, second].sort()],
    ],
  );
  await new Promise((done) => setTimeout(done, 100));
  watch.sync();
  assert.deepEqual(
    sent.slice(2).map((e) => [e.conversationId, e.title]),
    [[third, "整理相册"]],
  );
  watch.stop();
  store.close();
});

test("a task stopped on its person can be set aside on their word: off their list as it stands, back when it stops again or its time comes", async () => {
  const { tasks, call, biscuit, session, add, watch, running, sent, store } = setup("task-aside-stopped");
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
  const failed = session(biscuit.id, { title: "升级依赖" });
  const asking = session(biscuit.id, { title: "换主题" });
  const fail = () => add(failed, person("升级"), said("", { stopReason: "error", errorMessage: "The network is down" }));
  fail();
  add(asking, asked("用哪个主题？"));
  watch.sync();
  assert.deepEqual([tasks.get(failed)?.status.mark, tasks.get(asking)?.status.mark], ["needs", "needs"]);

  add(biscuit.id, person("这两个先不做"));
  const until = { later_until: "2099-01-05T09:00:00+08:00" };
  for (const task of [failed, asking]) await call(biscuit, "update_task", { id: task, ...until });
  watch.sync();
  for (const [id, line] of [
    [failed, "The network is down"],
    [asking, "用哪个主题？"],
  ] as const) {
    const { attention, mark, line: says } = tasks.get(id)!.status;
    assert.deepEqual([attention, mark, says], ["parked", undefined, line]);
  }
  assert.equal(watch.blockedSeen(biscuit.userId), 0, "nor in the app icon's count");

  // It runs again and stops on the very same: that is new.
  running.add(failed);
  watch.listChanged([{ id: failed, kind: "session", running: true }]);
  fail();
  running.delete(failed);
  watch.listChanged([{ id: failed, kind: "session", running: false }]);
  watch.sync();
  assert.deepEqual([tasks.get(failed)?.status.attention, tasks.get(failed)?.parkedAt], ["blocked", null]);
  // Another question in the one set aside is not what they set aside.
  tasks.park(asking, Date.now() + 60_000);
  store.attention.resolveConversation(asking, "answered", "k-new");
  add(asking, asked("深色也要吗？"));
  watch.sync();
  assert.deepEqual([tasks.get(asking)?.status.line, tasks.get(asking)?.parkedAt], ["深色也要吗？", null]);

  // Its time comes with the question still open: told once, with the question.
  tasks.park(asking, Date.now() + 20);
  watch.sync();
  const before = sent.length;
  await wait(40);
  watch.sync();
  watch.sync();
  assert.deepEqual([tasks.get(asking)?.status.mark, sent.slice(before).map((e) => e.body)], ["needs", ["Time’s up: 深色也要吗？"]]);
  watch.stop();
  store.close();
});

test("finishing deletes nothing: the person writing in the session again opens the task, and what it waited on goes with the new turn", () => {
  const { tasks, watch, running, session, add, store, biscuit } = setup("task-done-reopens");
  const id = session(biscuit.id);
  const task = tasks.update(id, { title: "调研" });
  add(id, person("调研一下"), said("三家的定价对比做完了。"));
  tasks.close(task.id, "person");
  watch.sync();
  assert.deepEqual([tasks.get(task.id)?.status.attention, store.conversation(id)?.status], ["done", "ready"]);
  watch.personWrote(store.conversation(id)!, "再问一句");
  assert.equal(tasks.get(task.id)?.status.attention, "quiet");
  // It waits on someone: the session's next turn ends that, its person's park it does not.
  tasks.update(task.id, { waitingOn: "Dana 的回复" });
  running.add(id);
  watch.listChanged([{ id, kind: "session", running: true }]);
  assert.equal(tasks.get(task.id)?.waitingOn, null);
  running.delete(id);
  watch.listChanged([{ id, kind: "session", running: false }]);
  tasks.park(task.id, Date.now() + 60_000);
  running.add(id);
  watch.listChanged([{ id, kind: "session", running: true }]);
  assert.equal(tasks.get(task.id)?.status.attention, "parked");
  watch.stop();
  store.close();
});

test("finished work is taken up again on its person's word, not by an assistant that was woken", async () => {
  const { store, host, tasks, session, add, call, main } = setup("task-finished-again");
  const handed: string[] = [];
  Object.assign(host, {
    command: async (key: string, id: string) => {
      handed.push(id);
      return { t: "ack", key, status: "accepted" };
    },
  });
  const send = (id: string) => call<{ sent: boolean; reason?: string }>(main, "send_to_task", { id, message: "one more thing" });
  const finish = (by: string, archived = false) => {
    const id = session(TEST_MAIN);
    const task = tasks.update(id, { title: id });
    tasks.close(task.id, by);
    if (archived) store.archiveConversation(id);
    return { id, task: () => tasks.get(task.id)! };
  };
  const byPerson = finish("person");
  const byServer = finish("auto");
  const putAway = finish("auto", true);

  // Woken by a note: what its person finished, or what was put away, stays finished.
  add(TEST_MAIN, person("hello"), said("hi"));
  for (const one of [byPerson, putAway]) assert.deepEqual([(await send(one.id)).reason, one.task().doneAt === null], ["finished", false]);
  // What the server finished by itself while its session is there still goes on.
  assert.equal((await send(byServer.id)).sent, true);
  assert.deepEqual(handed, [byServer.id]);

  // Asked by its person, this turn.
  add(TEST_MAIN, person("more on both of those"));
  for (const one of [byPerson, putAway]) {
    assert.equal((await send(one.id)).sent, true);
    assert.deepEqual(one.id, handed.at(-1));
  }
});
