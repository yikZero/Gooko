// Background commands (src/jobs/jobs.ts): real processes, the host faked; a clock that can be moved for time limits.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { BackgroundPump } from "../src/background/pump.ts";
import { WakeGate } from "../src/gooko/wake-gate.ts";
import { exitPath } from "../src/jobs/command.ts";
import { handleJobDialog } from "../src/jobs/dialog.ts";
import { type JobRecord, Jobs, MAX_RUNNING_PER_CONVERSATION } from "../src/jobs/jobs.ts";
import { waitedFor } from "../src/jobs/wait.ts";
import type { InputDetails } from "../src/protocol.ts";
import { isAlive } from "../src/signals.ts";
import { letGo, noSubagents, scratch, TEST_USER, testHome, testStore, until, WAITS_FOR_GO } from "./helpers.ts";

interface Sent {
  readonly id: string;
  readonly message: string;
  readonly customType: string;
  readonly details?: InputDetails;
}

function setup(t: { after(fn: () => void): void }, name: string, options: { refuse?: boolean } = {}) {
  const root = scratch(name);
  const home = testHome(root);
  const store = testStore(join(root, "app.sqlite"));
  const work = join(root, "work");
  mkdirSync(join(work, "sub"), { recursive: true });
  for (const id of ["s1", "s2"]) {
    store.upsertConversation({
      id,
      kind: "session",
      cwd: work,
      title: id,
      userId: TEST_USER,
      ownerConversation: `main_${TEST_USER}`,
      origin: "gooko",
      followUp: false,
    });
  }
  const sent: Sent[] = [];
  const state: { refuse: boolean; busy: boolean; awaiting: boolean; held: boolean; clock: number; gate?: Promise<void> } = {
    refuse: options.refuse ?? false,
    busy: false,
    awaiting: false,
    held: false,
    clock: Date.now(),
  };
  const host = {
    launchEnv: () => ({ PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: root, FROM_PI: "yes" }),
    isRunning: () => state.busy,
    ...noSubagents,
  };
  const all: Jobs[] = [];
  const pumps: BackgroundPump[] = [];
  let activePump: BackgroundPump | undefined;
  const make = (extra: { mergeMs?: number; pollMs?: number; awaitingOwnerInput?: (id: string) => boolean } = {}) => {
    const gate = new WakeGate({
      isArchived: (id) => !store.conversation(id) || store.conversation(id)?.status === "archived",
      awaitingOwnerInput: (id) => (extra.awaitingOwnerInput ? extra.awaitingOwnerInput(id) : state.awaiting),
      isRunning: () => state.busy,
      isBusy: () => state.busy,
      busyRetryMs: 50,
    });
    const pump = new BackgroundPump({
      gate,
      isBusyForClaim: () => state.busy,
      beginBackgroundRun: () => !state.busy,
      cancelBackgroundRunIfStarting: () => undefined,
      recordCommand: (key, id, claim) => {
        store.recordCommand(key, id, { type: "prompt", message: claim.content }, { origin: "system", intent: claim.intent, details: claim.commandDetails });
      },
      wakePi: async (id) => {
        if (state.refuse) throw new Error("restarting");
        const claimed = pump.handleWakeClaim(id, !state.busy);
        if (claimed.messages.length === 0) return false;
        await state.gate;
        for (const msg of claimed.messages) {
          const cmdKey = String(msg.details.commandKey ?? "");
          const meta = cmdKey ? store.commandMetaBatch([cmdKey]).get(cmdKey) : undefined;
          sent.push({ id, message: msg.content, customType: msg.customType, details: meta?.details });
        }
        pump.onEntriesPersisted(
          id,
          claimed.messages.map((msg) => ({ type: "custom_message", customType: msg.customType, details: msg.details })),
        );
        return true;
      },
      sessionOwnerOf: () => TEST_USER,
      isStopped: () => false,
      retryMs: 200,
    });
    const jobs = new Jobs({
      home,
      store,
      host,
      pollMs: 50,
      mergeMs: 150,
      now: () => state.clock,
      held: () => state.held,
      onPoke: (id) => pump.poke(id),
      ...extra,
    });
    pump.register(jobs);
    all.push(jobs);
    pumps.push(pump);
    activePump = pump;
    return jobs;
  };
  t.after(() => {
    for (const pump of pumps) pump.dispose();
    for (const jobs of all) {
      for (const pid of jobs.pgids()) {
        try {
          process.kill(-pid, "SIGKILL");
        } catch {}
      }
      jobs.stop();
    }
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const row = (id = "s1") => store.conversation(id)!;
  const poke = (id = "s1") => activePump?.poke(id);
  const pump = () => activePump!;
  return { root, home, store, work, sent, state, make, row, poke, pump };
}

test("a command runs in the background as bash would, its output in its log, and its end wakes the conversation once", async (t) => {
  const h = setup(t, "jobs-run");
  const jobs = h.make();
  jobs.start();
  const job = jobs.run(h.row(), {
    command: 'echo "out $FROM_PI $GOOKO_JOB_ID $GOOKO_CONVERSATION" && pwd && echo oops >&2 && exit 3',
    description: "Run it",
    cwd: "sub",
  });
  // The environment of the conversation's Pi, its folder (relative to the conversation's), both streams in the log.
  await until(() => job.state !== "running", "its end");
  assert.equal(job.state, "exited");
  assert.equal(job.exitCode, 3);
  const log = readFileSync(job.logPath, "utf8");
  assert.match(log, new RegExp(`out yes ${job.id} s1\\n.*/work/sub\\n`));
  assert.match(log, /oops/);
  assert.ok(job.logPath.startsWith(join(h.root, "users", TEST_USER, "jobs", "s1")), job.logPath);
  await until(() => h.sent.length === 1, "the wake-up");
  const [woke] = h.sent;
  assert.equal(woke!.id, "s1");
  assert.equal(woke!.customType, "gooko-job");
  assert.equal(woke!.details?.kind, "job");
  assert.equal(woke!.details?.kind === "job" && woke!.details.jobs[0]?.exitCode, 3);
  assert.equal(woke!.details?.kind === "job" && woke!.details.failed, true);
  assert.equal(woke!.details?.kind === "job" && woke!.details.jobs.length, 1);
  assert.doesNotMatch(woke!.message, /<!--gooko:from/);
  assert.match(woke!.message, new RegExp(`${job.id} "Run it" .*exited with code 3 after`));
  assert.match(woke!.message, /Last lines:\n```\nout yes/);
  assert.ok(woke!.message.includes(`Log: ${job.logPath}`));
  // Told once, and remembered as told.
  await sleep(300);
  assert.equal(h.sent.length, 1);
  assert.equal((JSON.parse(readFileSync(job.logPath.replace(/\.log$/, ".json"), "utf8")) as JobRecord).told, true);
});

test("commands ending together wake once; success with on_failure, and notify none, do not wake", async (t) => {
  const h = setup(t, "jobs-merge");
  const jobs = h.make({ mergeMs: 200 });
  jobs.start();
  // The wait for others stands still until all have ended.
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const a = jobs.run(h.row(), { command: "true", description: "First" });
  // Ending a few checks after the first.
  const b = jobs.run(h.row(), { command: "while [ ! -e go ]; do sleep 0.02; done; false", description: "Second" });
  const quiet = jobs.run(h.row(), { command: "true", description: "Fine", notify: "on_failure" });
  const none = jobs.run(h.row(), { command: "false", description: "Silent", notify: "none" });
  await until(() => a.state === "exited", "the first ends");
  writeFileSync(join(h.work, "go"), "");
  await until(() => [a, b, quiet, none].every((job) => job.state !== "running"), "all four end");
  t.mock.timers.tick(200);
  await until(() => h.sent.length > 0, "the wake-up");
  await sleep(400);
  assert.equal(h.sent.length, 1);
  assert.match(h.sent[0]!.message, /^2 background commands you started ended\./);
  assert.match(h.sent[0]!.message, /not your person: .* approves nothing you asked them\./, "never read as the person's yes");
  assert.equal(h.sent[0]!.details?.kind === "job" && h.sent[0]!.details.jobs.length, 2);
  assert.match(h.sent[0]!.message, /"First"[\s\S]*"Second"/);
  assert.doesNotMatch(h.sent[0]!.message, /Fine|Silent/);
  // A command that printed nothing says so.
  assert.match(h.sent[0]!.message, /It printed nothing\./);
});

/** Less than the five seconds after which a command that was asked to end is killed: what waits longer cannot tell the two apart. */
const BEFORE_KILL_MS = 4_000;

test("stop_job ends the command and what it started, and does not wake anyone", async (t) => {
  const h = setup(t, "jobs-stop");
  const jobs = h.make();
  jobs.start();
  const job = jobs.run(h.row(), { command: "sleep 60 & echo $! > child.pid; wait", description: "Serve" });
  await until(() => existsSync(join(h.work, "child.pid")) && readFileSync(join(h.work, "child.pid"), "utf8").trim() !== "", "the child");
  const child = Number(readFileSync(join(h.work, "child.pid"), "utf8"));
  assert.ok(isAlive(child));
  assert.deepEqual(jobs.pgids(), [job.pid]);
  assert.deepEqual(jobs.pgids("s1"), [job.pid]);
  assert.deepEqual(jobs.pgids("s2"), []);
  // Another conversation cannot see or stop it.
  assert.throws(() => jobs.halt(h.row("s2"), job.id), /No such background command/);
  jobs.halt(h.row(), job.id);
  assert.equal(job.state, "stopped");
  // Asked to end, all of it at once, not only the shell that started it.
  await until(() => !isAlive(child), "the child is gone", BEFORE_KILL_MS);
  assert.deepEqual(jobs.pgids(), []);
  await sleep(300);
  assert.equal(h.sent.length, 0);
});

/** Starts one child under job control and one detached by Node, each in a process group of its own; their pids go to a.pid and b.pid. */
const OWN_GROUPS = `set -m; sleep 60 & echo $! > a.pid; exec "${process.execPath}" -e '
  const child = require("node:child_process").spawn("sleep", ["60"], { detached: true, stdio: "ignore" });
  require("node:fs").writeFileSync("b.pid", String(child.pid));
  setInterval(() => {}, 1000);'`;

test("stopping a command, or archiving its conversation, also ends what it started in process groups of its own", async (t) => {
  const h = setup(t, "jobs-own-groups");
  const jobs = h.make();
  jobs.start();
  const start = async () => {
    const pidOf = (name: string) => (existsSync(join(h.work, name)) ? Number(readFileSync(join(h.work, name), "utf8")) : 0);
    for (const name of ["a.pid", "b.pid"]) rmSync(join(h.work, name), { force: true });
    const job = jobs.run(h.row(), { command: OWN_GROUPS, description: "Serve" });
    await until(() => pidOf("a.pid") > 0 && pidOf("b.pid") > 0, "its children");
    const children = [pidOf("a.pid"), pidOf("b.pid")];
    t.after(() => {
      for (const pid of children) if (isAlive(pid)) process.kill(pid, "SIGKILL");
    });
    assert.ok(children.every(isAlive));
    return { job, children };
  };
  const stopped = await start();
  jobs.halt(h.row(), stopped.job.id);
  await until(() => !stopped.children.some(isAlive), "the children are gone", BEFORE_KILL_MS);
  const archived = await start();
  await jobs.stopConversation("s1");
  assert.ok(!archived.children.some(isAlive), "archiving waits for them");
});

test("a command past its time limit is stopped and says so; one of an archived conversation just stops", async (t) => {
  const h = setup(t, "jobs-limits");
  const jobs = h.make();
  jobs.start();
  const slow = jobs.run(h.row(), { command: "sleep 60", description: "Slow", timeoutMinutes: 2 });
  const other = jobs.run(h.row("s2"), { command: "sleep 60", description: "Other" });
  h.state.clock += 2 * 60_000;
  h.store.archiveConversation("s2");
  await until(() => slow.state !== "running" && other.state !== "running", "both stop");
  assert.equal(slow.state, "timed_out");
  assert.equal(other.state, "stopped");
  await until(() => !isAlive(slow.pid) && !isAlive(other.pid), "the processes end");
  await until(() => h.sent.length === 1, "the wake-up");
  await sleep(300);
  assert.deepEqual(
    h.sent.map((sent) => sent.id),
    ["s1"],
  );
  assert.match(h.sent[0]!.message, /stopped at its time limit of 2m 0s/);
});

test("a conversation runs a few at once, and a command needs words and a folder that is there", async (t) => {
  const h = setup(t, "jobs-refuse");
  const jobs = h.make();
  jobs.start();
  for (let i = 0; i < MAX_RUNNING_PER_CONVERSATION; i += 1) jobs.run(h.row(), { command: "sleep 60", description: `Job ${i}` });
  assert.throws(() => jobs.run(h.row(), { command: "sleep 60", description: "One more" }), /already run here/);
  // Another conversation has its own.
  jobs.run(h.row("s2"), { command: "true", description: "Elsewhere" });
  assert.throws(() => jobs.run(h.row("s2"), { command: " ", description: "x" }), /command is empty/);
  assert.throws(() => jobs.run(h.row("s2"), { command: "true", description: "" }), /description is empty/);
  assert.throws(() => jobs.run(h.row("s2"), { command: "true", description: "x", cwd: "missing" }), /Not a folder/);
});

test("a restarted server goes on watching its commands, and does not mistake another process for one", async (t) => {
  const h = setup(t, "jobs-restart");
  const first = h.make();
  first.start();
  const survives = first.run(h.row(), { command: `${WAITS_FOR_GO}; echo done; exit 4`, description: "Survives" });
  const reused = first.run(h.row(), { command: "sleep 60", description: "Reused pid" });
  first.stop();
  // While Gooko was down, that one ended and its pid went to another process.
  process.kill(-reused.pid, "SIGKILL");
  const stranger = spawn("/bin/bash", ["-c", "sleep 60"], { detached: true, stdio: "ignore" });
  const record = reused.logPath.replace(/\.log$/, ".json");
  writeFileSync(record, JSON.stringify({ ...JSON.parse(readFileSync(record, "utf8")), pid: stranger.pid }));
  t.after(() => process.kill(-stranger.pid!, "SIGKILL"));
  // The next server checks each running record's process is the one it started.
  const second = h.make();
  second.start();
  letGo(h.work);
  const told = () => h.sent.map((sent) => sent.message).join("\n");
  await until(() => told().includes("Survives") && told().includes("Reused pid"), "both told");
  assert.match(told(), /"Survives"[^\n]*exited with code 4/);
  assert.match(told(), /"Reused pid"[^\n]*ended while Gooko restarted/);
  assert.match(told(), /done/);
  assert.equal(survives.state, "running", "the first server's record, left as it was");
  assert.ok(isAlive(stranger.pid!), "the stranger was left alone");
});

test("news not taken (Gooko restarting) is told later, by the next server if need be", async (t) => {
  const h = setup(t, "jobs-retry", { refuse: true });
  const first = h.make();
  first.start();
  const job = first.run(h.row(), { command: "exit 1", description: "Fails" });
  await until(() => job.state === "exited", "its end");
  await sleep(400);
  assert.equal(h.sent.length, 0);
  // The same server tries again.
  h.state.refuse = false;
  await until(() => h.sent.length === 1, "the wake-up");
  assert.match(h.sent[0]!.message, /"Fails"/);
  // Not taken before a restart: the next server tells it.
  h.state.refuse = true;
  const late = first.run(h.row(), { command: "exit 2", description: "Late" });
  await until(() => late.state === "exited", "its end");
  first.stop();
  h.state.refuse = false;
  h.make().start();
  await until(() => h.sent.length === 2, "the next server's wake-up");
  assert.match(h.sent[1]!.message, /"Late"/);
  assert.doesNotMatch(h.sent[1]!.message, /"Fails"/);
});

test("a subagent's answer is told whole, and one that a restart cut off is told as lost", async (t) => {
  const h = setup(t, "jobs-subagent");
  const first = h.make();
  first.start();
  const track = (command: string) => first.track(h.row(), { description: `Look at ${command}`, command, timeoutMs: 60_000 });
  const lines = Array.from({ length: 40 }, (_, at) => `finding ${at}`).join("\n");
  first.finish(track("a.ts"), lines);
  await until(() => h.sent.length === 1, "its answer");
  assert.ok(h.sent[0]!.message.includes(lines), "not only its last lines, as of a command");
  // What it had said when its time was up is worth as much.
  first.finish(track("b.ts"), "Half of it.", "took more than 60 minutes");
  await until(() => h.sent.length === 2, "the unfinished one");
  assert.match(h.sent[1]!.message, /did not finish: took more than 60 minutes[\s\S]*Half of it\./);
  const cut = track("c.ts");
  first.stop();
  first.finish(cut, "", "stopped midway"); // its agent ends with the server
  h.make().start();
  await until(() => h.sent.length === 3, "the next server's word");
  assert.match(h.sent[2]!.message, /"Look at c\.ts": did not finish: cut off: Gooko restarted/);
});

test("a command gone without its exit code is lost, and the bridge's answers name its log", async (t) => {
  const h = setup(t, "jobs-dialog");
  const jobs = h.make();
  jobs.start();
  const { id, log_path } = handleJobDialog(jobs, h.row(), "start_job", {
    command: "sleep 60",
    description: "Watch",
    notify: "none",
    timeout_minutes: 5,
  }) as Record<string, string>;
  assert.equal(log_path, jobs.list(h.row())[0]!.logPath);
  const running = handleJobDialog(jobs, h.row(), "list_jobs", { id }) as Record<string, unknown>;
  assert.deepEqual([running.state, running.stops_after, running.command], ["running", "5m 0s", "sleep 60"]);
  // Killed from outside: no exit code, so lost.
  process.kill(-Number(jobs.list(h.row())[0]!.pid), "SIGKILL");
  await until(() => jobs.list(h.row())[0]!.state === "lost", "lost");
  const status = handleJobDialog(jobs, h.row(), "list_jobs", {}) as { running: number; logs: string; jobs: Record<string, unknown>[] };
  assert.equal(status.running, 0);
  assert.equal(status.logs.replace("<id>", id!), log_path);
  assert.equal(status.jobs[0]!.id, id);
  assert.match(String(status.jobs[0]!.reason), /without leaving its exit code/);
  assert.throws(() => handleJobDialog(jobs, h.row("s2"), "list_jobs", { id }), /No such background command/);
  // notify none: nobody is woken.
  await sleep(300);
  assert.equal(h.sent.length, 0);
});

test("the list of a conversation's commands leaves out what they ran and those long over, never one still running or not told", async (t) => {
  const h = setup(t, "jobs-list");
  h.state.busy = true;
  const jobs = h.make({ pollMs: 60_000 });
  jobs.start();
  const list = () => handleJobDialog(jobs, h.row(), "list_jobs", {}) as { older_ended?: number; jobs: Record<string, unknown>[] };
  const server = jobs.run(h.row(), { command: `: ${"x".repeat(5_000)}; sleep 60`, description: "Dev server", notify: "none" });
  const untold = jobs.run(h.row(), { command: "exit 2", description: "Untold" });
  await until(() => existsSync(exitPath(untold.logPath)), "its end");
  jobs.check();
  // One a second on the clock the jobs go by: the newest first.
  const over: string[] = [];
  for (let i = 0; i < 7; i++) {
    h.state.clock += 1_000;
    const job = jobs.run(h.row(), { command: "sleep 60", description: `Stopped ${i}` });
    const stopped = handleJobDialog(jobs, h.row(), "stop_job", { id: job.id }) as Record<string, unknown>;
    assert.deepEqual([stopped.state, stopped.log_path, "last_lines" in stopped], ["stopped", job.logPath, false]);
    over.unshift(job.id);
  }
  const { jobs: rows, older_ended } = list();
  assert.deepEqual(rows.map((row) => row.id).sort(), [server.id, untold.id, ...over.slice(0, 5)].sort());
  assert.equal(older_ended, 2);
  assert.ok(JSON.stringify(list()).length < 1_500, "no command in it");
  assert.equal((handleJobDialog(jobs, h.row(), "list_jobs", { id: over[6]! }) as { state: string }).state, "stopped", "an older one is still there by its id");
  jobs.halt(h.row(), server.id);
});

test("background job claim records structured job details and customType", async (t) => {
  const h = setup(t, "jobs-details");
  const jobs = h.make();
  jobs.start();
  jobs.run(h.row(), { command: "true", description: "Quick" });
  await until(() => h.sent.length === 1, "the wake-up");
  assert.equal(h.sent[0]!.customType, "gooko-job");
  assert.equal(h.sent[0]!.details?.kind, "job");
  assert.equal(h.sent[0]!.details?.jobs[0]?.description, "Quick");
  assert.equal(h.sent[0]!.details?.failed, false);
});

test("an emoji where a long command, its description or its log is cut goes whole or not at all: half of one makes iOS drop the frame", async (t) => {
  const h = setup(t, "jobs-emoji-cut");
  const jobs = h.make();
  jobs.start();
  // Two lengths, so that the cut falls between the halves of an emoji in one of them.
  for (const pad of ["", "x"]) {
    jobs.run(h.row(), { command: `printf %s '${pad}${"🚀".repeat(1_000)}'; # ${pad}`, description: `${pad}${"🚀".repeat(100)}` });
  }
  const ended = () => h.sent.flatMap((sent) => (sent.details?.kind === "job" ? sent.details.jobs : []));
  await until(() => ended().length === 2, "both commands told");
  for (const job of ended())
    assert.ok(
      job.command?.isWellFormed() && job.tail?.isWellFormed() && job.description.isWellFormed(),
      JSON.stringify([job.command?.slice(-4), job.tail?.slice(0, 4), job.description.slice(-4)]),
    );
});

test("a command ending while the news of another is on its way is told once, after it", async (t) => {
  const h = setup(t, "jobs-slow-ack");
  let open!: () => void;
  h.state.gate = new Promise((resolve) => {
    open = resolve;
  });
  const jobs = h.make();
  jobs.start();
  // The conversation takes long to take the first news (a cold Pi, a compaction, a session waiting for a slot).
  const first = jobs.run(h.row(), { command: "true", description: "First" });
  await until(() => first.claimed === true, "its news to be on its way");
  const second = jobs.run(h.row(), { command: "true", description: "Second" });
  await until(() => second.state === "exited", "its end");
  await sleep(300);
  open();
  await until(() => h.sent.length === 2, "both told");
  await sleep(300);
  assert.equal(h.sent.length, 2);
  assert.match(h.sent[0]!.message, /"First"/);
  assert.doesNotMatch(h.sent[0]!.message, /"Second"/);
  assert.match(h.sent[1]!.message, /"Second"/);
  assert.doesNotMatch(h.sent[1]!.message, /"First"/);
});

test("stopping a command that has just ended keeps its exit code; archiving and a stopping server end them for good", async (t) => {
  const h = setup(t, "jobs-ends");
  // Looks rarely: the command ends between two looks.
  const jobs = h.make({ pollMs: 60_000 });
  jobs.start();
  const done = jobs.run(h.row(), { command: "exit 5", description: "Done" });
  await until(() => existsSync(exitPath(done.logPath)), "its exit file");
  jobs.halt(h.row(), done.id);
  assert.equal(done.state, "exited");
  assert.equal(done.exitCode, 5);
  // Archiving waits until they are gone, and nobody is told.
  const serve = jobs.run(h.row("s2"), { command: "trap 'sleep 0.4; exit 0' TERM; echo ready; while :; do sleep 0.05; done", description: "Serve" });
  await until(() => readFileSync(serve.logPath, "utf8").includes("ready"), "its trap");
  await jobs.stopConversation("s2");
  assert.equal(serve.state, "stopped");
  assert.ok(!isAlive(-serve.pid));
  // One that does not end when asked: the server stopping does not leave it behind.
  const stubborn = jobs.run(h.row(), { command: "trap '' TERM; echo ready; sleep 60", description: "Stubborn" });
  await until(() => readFileSync(stubborn.logPath, "utf8").includes("ready"), "its trap");
  jobs.halt(h.row(), stubborn.id);
  await sleep(200);
  assert.ok(isAlive(-stubborn.pid), "SIGTERM is ignored");
  jobs.stop();
  await until(() => !isAlive(-stubborn.pid), "it is gone", BEFORE_KILL_MS);
});

test("records are only taken from their own folder, and a session given to another person shows them none", async (t) => {
  const h = setup(t, "jobs-records");
  const first = h.make();
  first.start();
  const job = first.run(h.row(), { command: "sleep 60", description: "Mine" });
  first.stop();
  // A record naming a file elsewhere, and one of another conversation in this folder.
  const dir = join(h.root, "users", TEST_USER, "jobs", "s1");
  const forged = { ...(JSON.parse(readFileSync(join(dir, `${job.id}.json`), "utf8")) as JobRecord), state: "exited", told: false };
  writeFileSync(join(dir, "job_00000001.json"), JSON.stringify({ ...forged, id: "job_00000001", logPath: join(h.root, "elsewhere.log") }));
  writeFileSync(
    join(dir, "job_00000002.json"),
    JSON.stringify({ ...forged, id: "job_00000002", conversationId: "s2", logPath: join(dir, "job_00000002.log") }),
  );
  writeFileSync(join(dir, "job_00000003.json"), "{ not json");
  const second = h.make();
  second.start();
  assert.deepEqual(
    second.list(h.row()).map((listed) => listed.id),
    [job.id],
  );
  assert.deepEqual(second.list({ ...h.row(), userId: "someone-else" }), []);
  await sleep(300);
  assert.equal(h.sent.length, 0);
});

test("a command with secrets has them in its environment and its output reaches the log redacted", async (t) => {
  const h = setup(t, "jobs-secrets");
  const value = "sample-value-for-the-log-filter";
  const allowed = new Map([["API_TOKEN", value]]);
  const resolve = (names: readonly string[]) => {
    const missing = names.filter((name) => !allowed.has(name));
    return missing.length ? { ok: false as const, missing } : { ok: true as const, resolved: names.map((name) => ({ name, value: allowed.get(name)! })) };
  };
  const first = h.make();
  first.start();
  // Over the filter: whole lines, a long one without an end cut in two, its Base64 form, and the exit code of the command.
  const command = [
    'echo "value is $API_TOKEN"',
    'printf "%s" "$API_TOKEN" | base64',
    `head -c 70000 /dev/zero | tr '\\0' x; printf "%s" "$API_TOKEN"; echo`,
    WAITS_FOR_GO,
    "exit 3",
  ].join("; ");
  handleJobDialog(first, h.row(), "start_job", { command, description: "Call the API", secrets: ["API_TOKEN"] }, resolve);
  assert.deepEqual(first.list(h.row())[0]!.secrets, ["API_TOKEN"]);
  // Not allowed here: refused, nothing started.
  assert.throws(
    () => handleJobDialog(first, h.row(), "start_job", { command: "true", description: "Other", secrets: ["OTHER_KEY"] }, resolve),
    /not authorized for this conversation: OTHER_KEY/,
  );
  // One too short to redact: refused, as a log would keep it for days.
  allowed.set("PIN", "4821");
  assert.throws(
    () => handleJobDialog(first, h.row(), "start_job", { command: "true", description: "Pin", secrets: ["PIN"] }, resolve),
    /Too short to keep out of a log: PIN/,
  );
  assert.equal(first.list(h.row()).length, 1);
  // A server restarting meanwhile still knows it by its command line.
  first.stop();
  const second = h.make();
  second.start();
  letGo(h.work);
  await until(() => h.sent.some((sent) => sent.message.includes("Call the API")), "told");
  const job = second.list(h.row())[0]!;
  assert.equal(job.exitCode, 3);
  const log = readFileSync(job.logPath, "utf8");
  assert.match(log, /^value is \[REDACTED:API_TOKEN\]$/m);
  assert.equal(log.match(/\[REDACTED:API_TOKEN\]/g)?.length, 3);
  assert.equal(log.match(/x/g)?.length, 70000);
  for (const shown of [log, h.sent.map((sent) => sent.message).join("\n"), JSON.stringify(handleJobDialog(second, h.row(), "list_jobs", { id: job.id }))]) {
    assert.ok(!shown.includes(value), "the secret is not shown");
    assert.ok(!shown.includes(Buffer.from(value).toString("base64").replace(/=+$/, "")), "nor its Base64");
  }
  // Its record names the secrets, never their values.
  assert.ok(!readFileSync(job.logPath.replace(/\.log$/, ".json"), "utf8").includes(value));
});

test("list_jobs and job_log_read suppress duplicate completion wakes once the finished job has been observed", async (t) => {
  const h = setup(t, "jobs-ack");
  // Long poll + merge delay so we can test on-demand refresh and timer cancellation deterministically.
  const jobs = h.make({ pollMs: 60_000, mergeMs: 120 });
  jobs.start();

  // 1. list_jobs refreshes a finished job on-demand and marks it observed so no stale wake fires.
  const j1 = jobs.run(h.row(), { command: "echo ok-1; exit 0", description: "Check 1" });
  await until(() => existsSync(exitPath(j1.logPath)), "j1 exit file");
  const view = handleJobDialog(jobs, h.row(), "list_jobs", { id: j1.id }) as Record<string, unknown>;
  assert.equal(view.state, "exited");
  assert.equal(view.exit_code, 0);
  assert.equal(view.last_lines, "ok-1");
  await sleep(220);
  assert.equal(h.sent.length, 0, "list_jobs already returned the finished state; no stale wake should fire");

  // 2. Reading a still-running job's log does NOT suppress its later completion wake; reading AFTER exit DOES suppress it (including @-prefixed paths).
  const gateFile = join(h.root, "j2.go");
  const j2 = jobs.run(h.row(), {
    command: `echo running; while [ ! -f "${gateFile}" ]; do sleep 0.05; done; echo done-2`,
    description: "Check 2",
  });
  await until(() => readFileSync(j2.logPath, "utf8").includes("running"), "j2 running output");
  assert.deepEqual(handleJobDialog(jobs, h.row(), "job_log_read", { path: j2.logPath }), { acknowledged: 0 });
  writeFileSync(gateFile, "go");
  await until(() => existsSync(exitPath(j2.logPath)), "j2 exit file");
  // Trigger poll so the wake timer is armed, then read the finished log before mergeMs fires.
  jobs.check();
  assert.deepEqual(handleJobDialog(jobs, h.row(), "job_log_read", { path: `@${j2.logPath}` }), { acknowledged: 1 });
  await sleep(220);
  assert.equal(h.sent.length, 0, "reading the finished log cancelled the pending completion wake");

  // 3. Summary list_jobs({}) omits last_lines, so it must NOT suppress the completion wake for an unseen failure.
  const j3 = jobs.run(h.row(), { command: "echo boom-3; exit 2", description: "Check 3" });
  await until(() => existsSync(exitPath(j3.logPath)), "j3 exit file");
  handleJobDialog(jobs, h.row(), "list_jobs", {});
  await until(() => h.sent.some((m) => m.message.includes("Check 3")), "j3 completion wake still fires after summary list");

  // 4. stop_job on a job that already exited returns exit_code + last_lines and suppresses any duplicate wake.
  const sentBefore = h.sent.length;
  const j4 = jobs.run(h.row(), { command: "echo fast-4; exit 1", description: "Check 4" });
  await until(() => existsSync(exitPath(j4.logPath)), "j4 exit file");
  const halted = handleJobDialog(jobs, h.row(), "stop_job", { id: j4.id }) as Record<string, unknown>;
  assert.deepEqual([halted.state, halted.exit_code, halted.last_lines], ["exited", 1, "fast-4"]);
  await sleep(220);
  assert.equal(h.sent.length, sentBefore, "stop_job on already-exited job suppressed duplicate wake");
});

test("finished jobs defer while busy or awaiting owner input (ask_user / request_secret), report pendingCount, and wake once unblocked", async (t) => {
  const h = setup(t, "jobs-wake-gate");
  h.state.busy = true;
  const jobs = h.make({ pollMs: 60_000, mergeMs: 0 });
  jobs.start();

  // 1. Job finishes while conversation is busy: never pushed into Pi's follow-up queue, stays pendingDelivery for header pill.
  const j1 = jobs.run(h.row(), { command: "echo done-busy", description: "Install deps" });
  await until(() => existsSync(exitPath(j1.logPath)), "j1 exit file");
  jobs.check();
  await sleep(120);
  assert.equal(h.sent.length, 0, "must not push job wake into a busy turn's Pi queue");
  assert.equal(jobs.pendingCount(h.row()), 1);
  assert.equal(jobs.listForClient(h.row()).find((item) => item.id === j1.id)?.pendingDelivery, true);
  // 2. Turn finishes with an unanswered ask_user / pending secret: still deferred, ask_user stays intact!
  h.state.busy = false;
  h.state.awaiting = true;
  h.poke("s1");
  await sleep(120);
  assert.equal(h.sent.length, 0, "must not wake while awaiting owner input (ask_user / request_secret)");
  assert.equal(jobs.pendingCount(h.row()), 1);

  // 3. Owner clears the gate: pump.poke wakes ONCE and clears pendingCount / pendingDelivery.
  h.state.awaiting = false;
  h.poke("s1");
  await until(() => h.sent.length === 1, "woken after unblocked");
  assert.ok(h.sent[0]!.message.includes("Install deps"));
  assert.equal(jobs.pendingCount(h.row()), 0);
  assert.equal(jobs.listForClient(h.row()).find((item) => item.id === j1.id)?.pendingDelivery, undefined);
  // list_jobs says when it started and ended, and that its end is no news any more.
  const told = handleJobDialog(jobs, h.row(), "list_jobs", { id: j1.id }) as Record<string, unknown>;
  for (const key of ["started_at", "ended_at", "told_you_at"]) assert.match(String(told[key]), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}( \S+)?$/, key);
  assert.equal((JSON.parse(readFileSync(j1.logPath.replace(/\.log$/, ".json"), "utf8")) as JobRecord).noticeAt, h.state.clock);

  // 4. Archiving a conversation with a deferred job (+ awaiting ask_user) clears pendingCount and stops retrying.
  h.state.awaiting = true;
  const j2 = jobs.run(h.row(), { command: "echo done-before-archive", description: "Build before archive" });
  await until(() => existsSync(exitPath(j2.logPath)), "j2 exit file");
  jobs.check();
  assert.equal(jobs.pendingCount(h.row()), 1);
  h.store.setStatus("s1", "archived");
  await jobs.stopConversation("s1");
  assert.equal(jobs.pendingCount(h.row()), 0);
  assert.equal(h.sent.length, 1);
});

/** What the log filter writes of `parts`, each given it a moment after the one before, as a command prints. */
async function filterLog(secrets: Record<string, string>, parts: readonly string[]): Promise<string> {
  const filter = spawn(process.execPath, [fileURLToPath(new URL("../src/jobs/redact-log.ts", import.meta.url))], {
    env: { ...process.env, ...secrets, GOOKO_JOB_SECRETS: Object.keys(secrets).join(",") },
    stdio: ["pipe", "pipe", "inherit"],
  });
  let out = "";
  filter.stdout.on("data", (chunk: Buffer) => {
    out += chunk.toString("utf8");
  });
  for (const part of parts) {
    filter.stdin.write(part);
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  filter.stdin.end();
  await new Promise((resolve) => filter.on("close", resolve));
  return out;
}

/** What the server stores of a tool call's result. */
/** Stores entries of a turn of s1 as the host does: in the store first, then told to the pump. */
const persist = (h: ReturnType<typeof setup>, ...messages: Record<string, unknown>[]) => {
  const entries = messages.map((message) => ({ type: "message", id: randomUUID(), parentId: null, timestamp: new Date().toISOString(), message }));
  h.store.appendEntries("s1", entries);
  h.pump().onEntriesPersisted("s1", entries);
};
const resultOf = (callId: string) => ({ role: "toolResult", toolCallId: callId, content: [] });
const reply = (stopReason: string) => ({ role: "assistant", content: [{ type: "text", text: "Seen." }], stopReason });
const askEnded = (jobs: Jobs, row: ReturnType<ReturnType<typeof setup>["row"]>, callId: string) =>
  (handleJobDialog(jobs, row, "jobs_ended", { callId }) as { text?: string }).text;

test("a command that ends while a turn runs is told with that turn's next tool result, once, and wakes nobody after", async (t) => {
  const h = setup(t, "in-turn");
  const jobs = h.make();
  jobs.start();
  h.state.busy = true;
  const job = jobs.run(h.row(), { command: "echo checked; exit 3", description: "Checks" });
  assert.equal(askEnded(jobs, h.row("s2"), "call-0"), undefined, "another conversation's");
  await until(() => existsSync(exitPath(job.logPath)), "its end");
  // Not held for others that may end too: this result may be the turn's last.
  const text = askEnded(jobs, h.row(), "call-1");
  assert.match(text ?? "", /^\[From Gooko, not part of the result above\] A background command you started ended\./);
  assert.match(text ?? "", new RegExp(`${job.id} "Checks".*exited with code 3[\\s\\S]*checked`));
  assert.equal(askEnded(jobs, h.row(), "call-2"), undefined, "the next result does not say it again");
  persist(h, resultOf("call-1"), reply("stop"));
  h.state.busy = false;
  h.pump().releaseUnpersisted("s1", "settled");
  h.poke();
  await sleep(400);
  assert.deepEqual(h.sent, []);
  assert.equal(jobs.pendingCount(h.row()), 0);
});

test("told with a result the model never read, it is told again: after a closing call, Stop, a failed request or a crash, by the next server too", async (t) => {
  const h = setup(t, "in-turn-lost");
  const jobs = h.make();
  jobs.start();
  const ended = async (id: string, description: string, on = jobs) => {
    h.state.busy = true;
    const job = on.run(h.row(), { command: "true", description });
    await until(() => existsSync(exitPath(job.logPath)), "its end");
    assert.match(askEnded(on, h.row(), id) ?? "", new RegExp(description));
  };
  const cuts = [
    ["Never stored", "settled", () => []],
    ["Closed the turn", "settled", (id: string) => [resultOf(id)]],
    ["Stopped", "settled", (id: string) => [resultOf(id), reply("aborted")]],
    ["Gave way", "settled", (id: string) => [resultOf(id), { ...reply("stop"), content: [] }, reply("aborted")]],
    ["Request failed", "settled", (id: string) => [resultOf(id), reply("error")]],
    ["Pi crashed", "exit", (id: string) => [resultOf(id)]],
  ] as const;
  for (const [index, [name, reason, stored]] of cuts.entries()) {
    await ended(`cut-${index}`, name);
    persist(h, ...stored(`cut-${index}`));
    h.state.busy = false;
    h.pump().releaseUnpersisted("s1", reason);
    if (reason === "settled") h.poke();
    await until(() => h.sent.length === index + 1, `the news after: ${name}`);
    assert.match(h.sent[index]!.message, new RegExp(name));
  }
  // A turn that began before the one before it had settled keeps what its own calls carry.
  await ended("newer-turn", "Of the newer turn");
  h.pump().releaseUnpersisted("s1", "settled");
  assert.equal(askEnded(jobs, h.row(), "newer-turn-2"), undefined);
  persist(h, resultOf("newer-turn"), reply("toolUse"));
  // The server stops with one result read and one only stored.
  await ended("read", "Read in time");
  const missed = h.store.appendEntries.bind(h.store, "s1"); // in the store, though this server never got to see it
  missed(
    [resultOf("read"), reply("toolUse")].map((message, i) => ({ type: "message", id: `m${i}`, parentId: null, timestamp: new Date().toISOString(), message })),
  );
  await ended("not-read", "Cut off");
  persist(h, resultOf("not-read"));
  jobs.stop();
  h.state.busy = false;
  h.make().start();
  await until(() => h.sent.length === cuts.length + 1, "the next server's news");
  await sleep(300);
  assert.equal(h.sent.length, cuts.length + 1);
  assert.match(h.sent.at(-1)!.message, /Cut off/);
  assert.doesNotMatch(h.sent.at(-1)!.message, /Read in time|newer turn/);
});

test("list_jobs that shows how one ended tells it with its own result, told again when nobody read that", async (t) => {
  const h = setup(t, "shown");
  const jobs = h.make();
  jobs.start();
  h.state.busy = true;
  const job = jobs.run(h.row(), { command: "exit 4", description: "Shown" });
  await until(() => existsSync(exitPath(job.logPath)), "its end");
  handleJobDialog(jobs, h.row(), "list_jobs", { id: job.id, callId: "look" });
  assert.equal(askEnded(jobs, h.row(), "look"), undefined, "not said twice in one result");
  h.state.busy = false;
  h.pump().releaseUnpersisted("s1", "exit");
  h.poke();
  await until(() => h.sent.length === 1, "the news");
  assert.match(h.sent[0]!.message, /"Shown".*exited with code 4/);
});

test("a wait ends with the first command to end, at its limit, at once with nothing to wait for, with its turn, and when Gooko restarts", async (t) => {
  const h = setup(t, "wait");
  const jobs = h.make();
  jobs.start();
  h.state.busy = true;
  const wait = async (seconds: number, id?: string) =>
    ((await handleJobDialog(jobs, h.row(), "job_wait", { seconds, ...(id ? { id } : {}) })) as { outcome: string }).outcome;
  assert.equal(await wait(60), "none");
  const server = jobs.run(h.row(), { command: "sleep 60", description: "Dev server", notify: "none" });
  assert.equal(await wait(60), "none", "a server left running never ends");
  const slow = jobs.run(h.row(), { command: "sleep 60", description: "Slow" });
  assert.equal(await wait(0.2, slow.id), "limit");
  jobs.run(h.row(), { command: "sleep 0.7", description: "Quick" });
  assert.equal(await wait(60, slow.id), "ended", "news of another ends it too");
  assert.match(askEnded(jobs, h.row(), "call-1") ?? "", /Quick/);
  const held = wait(60);
  h.state.held = true;
  assert.equal(await held, "limit");
  h.state.held = false;
  const left = wait(60);
  h.state.busy = false; // stopped, or its person wrote: nobody waits any more
  assert.equal(await left, "limit");
  await assert.rejects(async () => wait(1, "job_00000000"), /No such background command/);
  jobs.halt(h.row(), server.id);
});

test("a conversation waits for the command whose end wakes it, not for a server it keeps open; a turn only while it waits itself", async (t) => {
  const h = setup(t, "waited-for");
  const jobs = h.make();
  jobs.start();
  const waits = () => waitedFor(jobs, h.row(), h.state.busy)?.description;
  jobs.run(h.row(), { command: "sleep 60", description: "Dev server", notify: "none" });
  const watcher = jobs.run(h.row(), { command: "sleep 60", description: "Watcher", notify: "on_failure" });
  assert.equal(waits(), undefined);
  const build = jobs.run(h.row(), { command: "sleep 60", description: "Build" });
  h.state.clock += 1000;
  jobs.run(h.row(), { command: "sleep 60", description: "Tests" });
  assert.deepEqual(waitedFor(jobs, h.row(), h.state.busy), { description: "Build", startedAt: build.startedAt }, "of several, the one that runs longest");
  h.state.busy = true;
  assert.equal(waits(), undefined, "a turn at work");
  const wait = handleJobDialog(jobs, h.row(), "job_wait", { seconds: 0.2, id: watcher.id });
  assert.equal(waits(), "Watcher", "a turn that waits for that one");
  await wait;
  assert.equal(waits(), undefined, "at work again");
});

test("the log filter redacts a secret however the output reaching it is cut", async () => {
  // Cut by its flush of a long line: whole there, though the flush cuts across it.
  const value = "sample-value-for-the-log-filter";
  const long = "x".repeat(65_600);
  assert.equal(await filterLog({ API_TOKEN: value }, [`${long}${value}${"y".repeat(30)}`]), `${long}[REDACTED:API_TOKEN]${"y".repeat(30)}`);
  // Its URL-encoded form, 9 characters for each one of the secret, cut by the command's own writes.
  const word = "密钥".repeat(8);
  const encoded = encodeURIComponent(word);
  assert.equal(await filterLog({ WORD: word }, [`${long}${encoded.slice(0, 130)}`, `${encoded.slice(130)}\n`]), `${long}[REDACTED:WORD]\n`);
  // Its hex form, twice as long as the secret and longer than its other forms, cut by the command's own writes.
  const hex = Buffer.from("sample-value-forty-characters-long-00001").toString("hex");
  assert.equal(
    await filterLog({ HEX_TOKEN: "sample-value-forty-characters-long-00001" }, [`${long}${hex.slice(0, 70)}`, `${hex.slice(70)}\n`]),
    `${long}[REDACTED:HEX_TOKEN]\n`,
  );
  // One of several lines, each too short to be redacted alone, printed a line at a time.
  const pair = "user-ab\npw-0x9!";
  assert.equal(await filterLog({ PAIR: pair }, ["before\nuser-ab\n", "pw-0x9!\nafter\n"]), "before\n[REDACTED:PAIR]\nafter\n");
});
