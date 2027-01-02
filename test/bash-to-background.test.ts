// A bash command that takes long goes on as a job (extensions/bash-to-background.ts, `Jobs.adopt`): the registered tool
// with real processes and a real Jobs; the bridge's answer goes straight to the job methods of the server.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { createBashToolDefinition, type ExtensionAPI, type ExtensionContext, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { movingBashOperations } from "../extensions/bash-to-background.ts";
import { registerDescribedBash } from "../extensions/described-bash.ts";
import type { HostCall } from "../extensions/host.ts";
import { wrapperArgs } from "../src/jobs/command.ts";
import { handleJobDialog } from "../src/jobs/dialog.ts";
import { Jobs, jobsDir, MAX_RUNNING_PER_CONVERSATION } from "../src/jobs/jobs.ts";
import { isAlive } from "../src/signals.ts";
import { endJobs, letGo, noSubagents, scratch, TEST_USER, testHome, testStore, until, WAITS_FOR_GO } from "./helpers.ts";

type Handler = (event: Record<string, unknown>) => unknown;
interface Outcome {
  readonly text: string;
  readonly isError: boolean;
}

function setup(
  t: TestContext,
  name: string,
  options: { foregroundMs?: number; steeredMs?: number; maxLogBytes?: number; quietMs?: number; onHandOver?: () => Promise<void>; room?: HostCall } = {},
) {
  const root = scratch(name);
  const home = testHome(root);
  const store = testStore(join(root, "app.sqlite"));
  const cwd = join(root, "work");
  mkdirSync(cwd, { recursive: true });
  store.upsertConversation({ id: "s1", kind: "session", cwd, title: "s1", userId: TEST_USER, ownerConversation: `main_${TEST_USER}`, origin: "owner" });
  const row = () => store.conversation("s1")!;
  const dir = jobsDir(home, TEST_USER, "s1");
  const all: Jobs[] = [];
  const server = () => {
    const jobs = new Jobs({
      home,
      store,
      host: { launchEnv: () => ({ PATH: process.env.PATH ?? "/usr/bin:/bin" }), isRunning: () => true, ...noSubagents },
      pollMs: 50,
      mergeMs: 1,
    });
    jobs.start();
    all.push(jobs);
    return jobs;
  };
  let jobs = server();
  const asked: string[] = [];
  const handlers = new Map<string, Handler[]>();
  let tool!: ToolDefinition;
  let isSteered = false;
  registerDescribedBash(
    {
      registerTool: (each: ToolDefinition) => {
        tool = each;
      },
      on: (event: string, handler: Handler) => handlers.set(event, [...(handlers.get(event) ?? []), handler]),
    } as unknown as ExtensionAPI,
    {
      dir,
      foregroundMs: options.foregroundMs ?? 400,
      steeredMs: options.steeredMs ?? 100,
      steered: () => isSteered,
      ...(options.maxLogBytes ? { maxLogBytes: options.maxLogBytes } : {}),
      ...(options.quietMs ? { quietMs: options.quietMs } : {}),
      host: async <T>(method: string, payload: unknown, signal?: AbortSignal) => {
        asked.push(method);
        if (method === "command_room") return options.room?.<T>(method, payload, signal);
        const answer = handleJobDialog(jobs, row(), method, payload as Record<string, unknown>) as T;
        if (method === "adopt_job") await options.onHandOver?.();
        return answer;
      },
    },
  );
  const emit = (event: string, data: Record<string, unknown> = {}) =>
    (handlers.get(event) ?? []).map((handler) => handler(data)).find((answer) => answer !== undefined);
  const steer = (waits = true) => {
    isSteered = waits;
  };
  const ctx = {
    cwd,
    sessionManager: { getSessionId: () => "pi-1", getSessionFile: () => undefined },
  } as unknown as ExtensionContext;
  const run = async (
    command: string,
    extra: { timeout?: number; independent?: boolean; id?: string; signal?: AbortSignal; tool?: ToolDefinition } = {},
  ): Promise<Outcome> => {
    try {
      const result = await (extra.tool ?? tool).execute(
        extra.id ?? "call-1",
        {
          command,
          ...(extra.timeout ? { timeout: extra.timeout } : {}),
          ...(extra.independent === undefined ? {} : { later_calls_independent: extra.independent }),
        },
        extra.signal,
        undefined,
        ctx as Parameters<ToolDefinition["execute"]>[4],
      );
      return {
        text: result.content.map((part) => (part.type === "text" ? part.text : "")).join(""),
        isError: (result as { isError?: boolean }).isError === true,
      };
    } catch (error) {
      return { text: (error as Error).message, isError: true };
    }
  };
  t.after(async () => {
    await endJobs(all, [row()]);
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const restart = () => {
    jobs.stop();
    jobs = server();
  };
  /** The ends told to the conversation, each once claimed and delivered: `count` of them, and what comes right after. */
  const told = async (count: number): Promise<string[]> => {
    const out: string[] = [];
    const take = () => {
      const claim = jobs.claim("s1");
      if (!claim) return;
      out.push(claim.content);
      jobs.delivered("s1", claim.ids);
    };
    await until(() => {
      take();
      return out.length >= count;
    }, `${count} ends`);
    for (const end = Date.now() + 300; Date.now() < end; await sleep(20)) take();
    return out;
  };
  return { root, cwd, dir, run, emit, steer, asked, told, restart, jobs: () => jobs, list: () => jobs.list(row()) };
}

/** For `quietMs`: what a command left running is waited for to its end. */
const TO_ITS_END = 10_000;

const files = (dir: string) => (existsSync(dir) ? readdirSync(dir) : []);

/** What a command there wrote with `echo $! > pid`. */
const pidIn = (cwd: string) => Number(readFileSync(join(cwd, "pid"), "utf8"));

test("a command that ends in time answers as Pi's own bash does and leaves nothing behind", async (t) => {
  const { cwd, dir, run, asked } = setup(t, "bash-quick", { foregroundMs: 20_000, quietMs: TO_ITS_END });
  const pi = createBashToolDefinition(cwd) as unknown as ToolDefinition;
  assert.deepEqual(await run("echo out; exit 3"), { text: "out\n\n\nCommand exited with code 3", isError: true });
  for (const command of [
    "printf 'no newline'",
    "true",
    "echo before; exit 3",
    "kill -9 $$",
    "cat; echo $0; pwd",
    "seq 1 5000 | tail -2500 | head -3",
    "echo 你好 | sed 's/好/们/'",
    "nosuchcommand",
  ]) {
    assert.deepEqual(await run(command), await run(command, { tool: pi }), command);
  }
  // Both outputs, in the order they were written. Not held against Pi's: it reads two pipes, whose order is chance.
  assert.deepEqual(await run("echo out; echo err >&2; echo end"), { text: "out\nerr\nend\n", isError: false });
  // Nor this one: Pi hears what comes after the shell's end for 100 ms, which a busy machine can take to run the second echo.
  assert.deepEqual(await run("(sleep 0.05; echo late) & echo first"), { text: "first\nlate\n", isError: false });
  // Linux opens the log anew for these and cuts it off; a Mac, where Gooko runs, writes on.
  if (process.platform === "darwin") assert.deepEqual(await run("echo a > /dev/stderr; echo b > /dev/stdout; echo c"), { text: "a\nb\nc\n", isError: false });
  const [ours, pis] = await Promise.all([run("echo x; sleep 60", { timeout: 2 }), run("echo x; sleep 60", { timeout: 2, tool: pi })]);
  assert.deepEqual(ours, pis);
  assert.deepEqual(files(dir), []);
  assert.deepEqual(asked, []);
  // What a command leaves running keeps its log: it may still write there.
  const left = setup(t, "bash-quick-left", { foregroundMs: 20_000 });
  assert.deepEqual(await left.run("sleep 60 & echo $! > pid; echo started"), { text: "started\n", isError: false });
  assert.equal(files(left.dir).filter((name) => name.endsWith(".log")).length, 1);
  process.kill(pidIn(left.cwd), "SIGKILL");
});

test("a command that takes long goes on as the same process, and its end is told once", async (t) => {
  const { cwd, dir, run, told, list } = setup(t, "bash-moves", { foregroundMs: 1000 });
  const moved = await run(`echo pid=$$; ${WAITS_FOR_GO}; echo done; exit 4`);
  assert.equal(moved.isError, false);
  const [job] = list();
  assert.ok(job);
  assert.match(moved.text, new RegExp(`goes on in the background as ${job.id}[\\s\\S]*Log: ${job.logPath}\\nOutput so far:\\npid=\\d+$`));
  assert.ok(isAlive(Number(/pid=(\d+)/.exec(moved.text)?.[1])), "the command itself goes on");
  letGo(cwd);
  const ends = await told(1);
  assert.equal(ends.length, 1);
  assert.match(ends[0]!, new RegExp(`${job.id}[\\s\\S]*exited with code 4`));
  assert.match(readFileSync(job.logPath, "utf8"), /^pid=\d+\ndone\n$/, "one run, all its output");
  assert.deepEqual(files(dir).sort(), [`${job.id}.exit`, `${job.id}.json`, `${job.id}.log`]);
});

test("a command handed over survives the server: the next one tells its end, once", async (t) => {
  const { cwd, run, told, list, restart } = setup(t, "bash-restart");
  await run(`${WAITS_FOR_GO}; echo survived`);
  restart();
  assert.equal(list()[0]?.state, "running");
  letGo(cwd);
  const ends = await told(1);
  assert.equal(ends.length, 1);
  assert.match(ends[0]!, /exited with code 0[\s\S]*survived/);
});

test("one that ends while the server takes it over is told by the server only", async (t) => {
  const { cwd, dir, run, told, list } = setup(t, "bash-race", {
    onHandOver: () => {
      letGo(cwd);
      return until(() => files(dir).some((name) => name.endsWith(".exit")), "the command's end");
    },
  });
  const moved = await run(`${WAITS_FOR_GO}; echo over`);
  assert.match(moved.text, /goes on in the background/);
  assert.equal(list().length, 1);
  assert.equal((await told(1)).length, 1);
});

test("its time limit counts from its start and goes with it; one near its limit is left to reach it", async (t) => {
  let askedAt = 0;
  const { run, told, list } = setup(t, "bash-limit", {
    onHandOver: async () => {
      askedAt = Date.now();
    },
  });
  assert.deepEqual(await run("sleep 20", { timeout: 1 }), { text: "Command timed out after 1 seconds", isError: true });
  assert.equal(list().length, 0);
  await run("sleep 60", { timeout: 11 });
  const [job] = list();
  assert.equal(job?.timeoutMs, 11_000);
  assert.ok(job && askedAt - job.startedAt >= 400, "the time in the foreground counts");
  assert.deepEqual(await told(0), []);
});

test("Stop ends a command that is still in the foreground, also while it is being handed over", async (t) => {
  const early = setup(t, "bash-stop", { foregroundMs: 20_000 });
  const stop = new AbortController();
  void until(() => existsSync(join(early.cwd, "up")), "the command to run").then(() => stop.abort());
  const stopped = await early.run("echo pid=$$; touch up; sleep 60", { signal: stop.signal });
  assert.match(stopped.text, /Command aborted$/);
  const pid = Number(/pid=(\d+)/.exec(stopped.text)?.[1]);
  // Killed at once; the system may take a moment to clear it away.
  await until(() => !isAlive(pid), "it to be gone");
  assert.deepEqual(files(early.dir), []);

  // Also what it started in a process group of its own.
  const own = setup(t, "bash-stop-own", { foregroundMs: 20_000 });
  const stopOwn = new AbortController();
  void until(() => existsSync(join(own.cwd, "up")), "the command to run").then(() => stopOwn.abort());
  const child = Number(/child=(\d+)/.exec((await own.run("set -m; sleep 60 & echo child=$!; touch up; wait", { signal: stopOwn.signal })).text)?.[1]);
  assert.ok(child > 0);
  await until(() => !isAlive(child), "what it started to be gone");

  const during = new AbortController();
  const late = setup(t, "bash-stop-late", { onHandOver: async () => during.abort() });
  assert.match((await late.run("sleep 30", { signal: during.signal })).text, /aborted/);
  assert.notEqual(late.list()[0]?.state, "running");
  assert.deepEqual(await late.told(0), [], "the person stopped it: no news");
});

test("a message to be read now frees the conversation sooner", async (t) => {
  const { run, emit, steer, list } = setup(t, "bash-steer", { foregroundMs: 60_000, steeredMs: 200 });
  assert.match((await run("sleep 0.6; echo waited")).text, /^waited/);
  setTimeout(() => steer(), 300);
  assert.match((await run("sleep 90")).text, /goes on in the background/);
  assert.equal(list().length, 1);
  // Read: the next command has its full time again.
  emit("turn_start");
  steer(false);
  assert.match((await run("sleep 0.6; echo again")).text, /^again/);
});

test("what follows it in the same message waits for the next turn", async (t) => {
  const { run, emit } = setup(t, "bash-batch");
  assert.equal(emit("tool_call", { toolCallId: "call-2", toolName: "bash" }), undefined);
  await run("sleep 60");
  assert.equal((emit("tool_call", { toolCallId: "call-2", toolName: "read" }) as { block?: boolean }).block, true);
  emit("turn_start");
  assert.equal(emit("tool_call", { toolCallId: "call-2", toolName: "read" }), undefined);
});

test("what follows a command that nothing later needs runs on, until one that is needed moves too", async (t) => {
  const { run, emit } = setup(t, "bash-batch-free");
  const isHeld = () => (emit("tool_call", { toolCallId: "call-2", toolName: "read" }) as { block?: boolean } | undefined)?.block === true;
  assert.match((await run("sleep 60", { independent: true })).text, /goes on in the background/);
  assert.equal(isHeld(), false);
  await run("sleep 61", { independent: false });
  assert.equal(isHeld(), true);
  await run("sleep 62", { independent: true });
  assert.equal(isHeld(), true, "the one before is still needed");
});

test("a message to be read now comes before what was written without knowing it", async (t) => {
  const { run, emit, steer } = setup(t, "bash-batch-steer");
  assert.match((await run("sleep 60", { independent: true })).text, /goes on in the background/);
  assert.equal(emit("tool_call", { toolCallId: "call-2", toolName: "bash" }), undefined);
  steer();
  assert.equal((emit("tool_call", { toolCallId: "call-2", toolName: "bash" }) as { block?: boolean } | undefined)?.block, true);
  assert.equal(emit("tool_call", { toolCallId: "call-1/3", toolName: "bash" }), undefined, "a script that runs already goes on");
});

test("the same command is not started twice in a folder while it runs", async (t) => {
  const { run, list, jobs, root } = setup(t, "bash-twin");
  await run("sleep 60");
  const [job] = list();
  const again = await run("sleep 60 ");
  assert.equal(again.isError, true);
  assert.match(again.text, new RegExp(`Not started: .*${job?.id}`));
  assert.equal(list().length, 1);
  jobs().halt({ id: "s1", userId: TEST_USER, cwd: root } as Parameters<Jobs["halt"]>[0], job!.id);
  assert.match((await run("sleep 60")).text, /goes on in the background/);
});

test("with no room for another it stays in the foreground, to its own end", async (t) => {
  const { run, jobs, root } = setup(t, "bash-full");
  const row = { id: "s1", userId: TEST_USER, cwd: root } as Parameters<Jobs["run"]>[0];
  for (let i = 0; i < MAX_RUNNING_PER_CONVERSATION; i += 1) jobs().run(row, { command: `sleep 3${i}`, description: `Job ${i}` });
  assert.equal(jobs().listForClient(row).length, MAX_RUNNING_PER_CONVERSATION, "the apps show every running one");
  assert.deepEqual(await run("sleep 1; echo here"), { text: "here\n", isError: false });
});

test("a codemode script's command keeps its exit code for the script", async (t) => {
  const { run, asked } = setup(t, "bash-nested");
  assert.match((await run("sleep 0.8; echo result", { id: "call-1/2" })).text, /^result/);
  assert.deepEqual(asked, []);
});

test("the server takes over only a process that writes to that log, and clears logs a crash left", async (t) => {
  const { dir, jobs, root, restart } = setup(t, "bash-adopt");
  const row = { id: "s1", userId: TEST_USER, cwd: root, status: "idle" } as unknown as Parameters<Jobs["adopt"]>[0];
  const claim = { pid: process.pid, command: "x", description: "", cwd: root, startedAt: Date.now() };
  assert.equal(jobs().adopt(row, { ...claim, id: "job_00000001" }), undefined);
  assert.equal(jobs().adopt(row, { ...claim, id: "../../x" }), undefined);
  mkdirSync(dir, { recursive: true });
  for (const name of ["job_0000000a.log", "job_0000000b.log"]) writeFileSync(join(dir, name), "x");
  const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
  utimesSync(join(dir, "job_0000000a.log"), old, old);
  restart();
  assert.deepEqual(files(dir), ["job_0000000b.log"]);
});

test("a command that prints without end does not hold Pi: its time limit, the size limit and Stop still end it", async (t) => {
  const limit = setup(t, "bash-flood", { foregroundMs: 20_000 });
  let ticks = 0;
  const timer = setInterval(() => {
    ticks += 1;
  }, 10);
  t.after(() => clearInterval(timer));
  // At most 100 MB in that time, however fast the disk: the size limit is not what ends this one.
  const paced = "while :; do head -c 2000000 /dev/zero | tr '\\0' 'x'; sleep 0.02; done";
  assert.match((await limit.run(paced, { timeout: 1 })).text, /timed out after 1 seconds$/);
  assert.ok(ticks >= 10, `Pi went on (${ticks} ticks)`);
  assert.deepEqual(files(limit.dir), []);
  const size = setup(t, "bash-flood-size", { foregroundMs: 20_000, maxLogBytes: 3 * 1024 * 1024 });
  const big = await size.run("yes");
  assert.equal(big.isError, true);
  assert.match(big.text, /\[Stopped: it printed more than 3 MB\][\s\S]*exited with code 137$/);
});

test("what a command leaves printing is ended at the size limit; output written before its shell ended is no reason to wait", async (t) => {
  const { cwd, dir, run } = setup(t, "bash-left-flood", { foregroundMs: 40_000, maxLogBytes: 30 * 1024 * 1024 });
  assert.match((await run("yes &")).text, /\[Stopped: it printed more than 30 MB\]/);
  assert.deepEqual(files(dir), []);
  // 25 MB, then a quiet child: done before the child is, or the limit reached.
  assert.equal((await run("sleep 60 & echo $! > pid; head -c 25000000 /dev/zero | tr '\\0' 'x'", { timeout: 30 })).isError, false);
  process.kill(pidIn(cwd), "SIGKILL");
});

test("a flood is not read to its end: what its shell left printing writes faster than Pi takes it in", async (t) => {
  const { cwd, dir } = setup(t, "bash-fast-flood");
  const MB = 1024 * 1024;
  const operations = movingBashOperations({ dir, maxLogBytes: 5 * MB }, { steered: () => false, handOver: async () => undefined, stop: async () => undefined });
  const slow = new Int32Array(new SharedArrayBuffer(4));
  let passedOn = 0;
  const onData = (data: Buffer) => {
    passedOn += data.length;
    Atomics.wait(slow, 0, 0, 2); // about 30 MB a second
    if (passedOn > 50 * MB) throw new Error("read on through the flood");
  };
  assert.equal((await operations.exec("yes &", cwd, { onData })).exitCode, 137);
  assert.ok(passedOn < 10 * MB, `${Math.round(passedOn / MB)} MB`);
});

test("a hand-over whose answer is lost is one all the same: the server tells, the call does not", async (t) => {
  const { cwd, run, told, list } = setup(t, "bash-answer-lost", { onHandOver: () => Promise.reject(new Error("bridge gone")) });
  assert.match((await run(`${WAITS_FOR_GO}; echo once`)).text, /goes on in the background/);
  assert.equal(list().length, 1);
  letGo(cwd);
  assert.equal((await told(1)).length, 1);
});

test("its time limit also ends what its shell left printing", async (t) => {
  const { cwd, run } = setup(t, "bash-left-printing", { foregroundMs: 20_000, quietMs: TO_ITS_END });
  const out = await run("(while true; do echo tick; sleep 0.02; done) & echo $! > pid", { timeout: 2 });
  assert.equal(out.isError, true);
  assert.match(out.text, /timed out after 2 seconds/);
  const pid = pidIn(cwd);
  await until(() => !isAlive(pid), "it to be gone");
});

test("a command that signals its own group keeps its exit code; one that cannot be started leaves nothing", async (t) => {
  const { dir, run } = setup(t, "bash-own-group", { foregroundMs: 20_000, quietMs: TO_ITS_END });
  assert.match((await run("trap 'exit 5' TERM; kill 0; sleep 1")).text, /exited with code 5$/);
  assert.match((await run("kill 0; sleep 1")).text, /exited with code 143$/);
  assert.match((await run("kill -9 0")).text, /exited with code 137$/);
  assert.equal((await run("echo a\0b")).isError, true);
  assert.deepEqual(files(dir), []);
});

test("one that waited in the foreground for room gets the default time from when it is taken over", async (t) => {
  const { dir, jobs, root } = setup(t, "bash-late-adopt");
  const row = { id: "s1", userId: TEST_USER, cwd: root, status: "ready" } as unknown as Parameters<Jobs["adopt"]>[0];
  mkdirSync(dir, { recursive: true });
  const logPath = join(dir, "job_0000000c.log");
  const child = spawn("/bin/bash", wrapperArgs("sleep 20", logPath), { detached: true, stdio: "ignore" });
  const ranFor = 35 * 60_000;
  const job = jobs().adopt(row, { id: "job_0000000c", pid: child.pid!, command: "sleep 20", description: "", cwd: root, startedAt: Date.now() - ranFor });
  assert.ok(job && job.timeoutMs >= ranFor + 30 * 60_000);
  jobs().check();
  assert.equal(job.state, "running");
});

/** A server without room: a wait there ends only with its signal. */
const FULL = (async (_method, payload, signal) => {
  if (!(payload as { wait?: boolean }).wait) return { held: "Waiting" };
  return new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
}) as HostCall;
/** Counts as a test run, and leaves a mark once it has started. */
const TEST_RUN = "echo > ran; make --version > /dev/null; echo tested";

test("on an overloaded computer a test run waits, any other command starts, and the person's message ends the wait", async (t) => {
  const { cwd, run, steer } = setup(t, "bash-room", { foregroundMs: 20_000, room: FULL });
  assert.deepEqual(await run("echo quick"), { text: "quick\n", isError: false });
  let over = false;
  const tested = run(TEST_RUN).finally(() => {
    over = true;
  });
  await sleep(500);
  assert.equal(over, false);
  assert.equal(existsSync(join(cwd, "ran")), false, "not started");
  steer();
  assert.match((await tested).text, /tested/);
});

test("Stop ends a wait for room, and the command never runs", async (t) => {
  const { cwd, run } = setup(t, "bash-room-stop", { room: FULL });
  const stop = new AbortController();
  const tested = run(TEST_RUN, { signal: stop.signal });
  await sleep(300);
  stop.abort();
  assert.deepEqual(await tested, { text: "aborted", isError: true });
  assert.equal(existsSync(join(cwd, "ran")), false);
});
