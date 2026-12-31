// Whether one more build or test run may start on this computer (src/jobs/room.ts, src/host-load.ts).
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { waitForRoom } from "../extensions/command-room.ts";
import type { HostCall } from "../extensions/host.ts";
import { hostOverloaded, linuxMemoryShort } from "../src/host-load.ts";
import { CommandRoom, type RoomDeps } from "../src/jobs/room.ts";
import { waitsForRoom } from "../src/shared/room-wait.ts";
import { until } from "./helpers.ts";

// The waits do not keep a server from ending, nor this process.
const alive = setInterval(() => undefined, 1_000);
after(() => clearInterval(alive));

const never = new AbortController().signal;

function room(options: Partial<RoomDeps> = {}) {
  const state = { overloaded: true, working: new Set(["busy"]), over: false };
  const it = new CommandRoom({
    overloaded: async () => state.overloaded,
    othersWork: (id, waiting) => [...state.working].some((other) => other !== id && !waiting.has(other)),
    over: () => state.over,
    lookMs: 5,
    apartMs: 0,
    ...options,
  });
  const started: string[] = [];
  const wait = (id: string, signal = never) => it.wait(id, signal).then(() => started.push(id));
  return { state, started, wait, free: (id: string) => it.free(id) };
}

test("a high load average holds nothing back while CPUs are idle; taken CPUs or no memory do", async () => {
  const read = (loadPerCore: number, idle: number, short = false) => ({
    loadPerCore: () => loadPerCore,
    idleShare: async () => idle,
    memoryShort: async () => short,
  });
  assert.equal(await hostOverloaded(4, read(21, 0.4)), false);
  assert.equal(await hostOverloaded(4, read(2, 0)), false, "one build that uses every core");
  assert.equal(await hostOverloaded(4, read(21, 0.01)), true);
  assert.equal(await hostOverloaded(4, read(0.5, 0.9, true)), true);
  assert.equal(linuxMemoryShort("MemTotal:       16000000 kB\nMemFree:          200000 kB\nMemAvailable:    8000000 kB\n"), false, "cache is not used up");
  assert.equal(linuxMemoryShort("MemTotal:       16000000 kB\nMemFree:          200000 kB\nMemAvailable:     300000 kB\n"), true);
});

test("a command starts at once without an overload, and with one when nothing else of Gooko's runs", async () => {
  const { state, free } = room();
  assert.equal(await free("a"), false);
  state.working.clear();
  assert.equal(await free("a"), true, "or load from elsewhere would hold everything back");
  state.working.add("busy");
  state.overloaded = false;
  assert.equal(await free("a"), true);
});

test("those that wait start oldest first and apart, and nobody starts before them", async () => {
  const { state, started, wait, free } = room({ apartMs: 300 });
  const all = [wait("a"), wait("b")];
  await sleep(50);
  assert.deepEqual(started, []);
  state.overloaded = false;
  await until(() => started.length > 0, "the first to start");
  assert.deepEqual(started, ["a"], "the load of the first does not show yet");
  assert.equal(await free("c"), false);
  await Promise.all(all);
  assert.deepEqual(started, ["a", "b"]);
});

test("conversations that only wait do not hold each other up", { timeout: 5_000 }, async () => {
  const { state, started, wait } = room();
  state.working = new Set(["a", "b"]);
  await Promise.race([wait("a"), wait("b")]);
  assert.equal(started.length, 1, "one goes, and is work the other waits for");
  state.working.delete(started[0]!);
  await until(() => started.length === 2, "the other to start");
});

test("a wait ends after its longest time, with its turn, and with Stop, which gives its place up", async () => {
  const limited = room({ maxWaitMs: 30 });
  await limited.wait("a");
  const ending = room();
  const turn = ending.wait("a");
  ending.state.over = true;
  await turn;
  const stopped = room();
  const stop = new AbortController();
  const first = stopped.wait("a", stop.signal);
  const second = stopped.wait("b");
  stop.abort();
  await first;
  stopped.state.overloaded = false;
  await second;
});

test("a command that waits says so, and that the wait is over, before it starts; one that starts at once says nothing", async () => {
  const updates = async (held: string | undefined) => {
    const said: { waits: boolean; blocks: number }[] = [];
    const host = (async (_method: string, input: { wait?: boolean }) => (input.wait || !held ? {} : { held })) as HostCall;
    const onUpdate = (partial: { content: unknown[] }) => void said.push({ waits: waitsForRoom(partial), blocks: partial.content.length });
    await waitForRoom(host, "pnpm test", { steered: () => false, onUpdate });
    return said;
  };
  assert.deepEqual(await updates("The computer is overloaded"), [
    { waits: true, blocks: 1 },
    { waits: false, blocks: 0 },
  ]);
  assert.deepEqual(await updates(undefined), []);
});
