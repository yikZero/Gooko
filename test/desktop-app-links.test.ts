// What reaches the desktop app from outside its window: `gooko://` links, and the Dock's menu.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createAppLinks } from "../apps/desktop/electron/app-links.ts";
import { dockConversations } from "../apps/desktop/electron/dock-menu.ts";
import { parseSafePairingLink } from "../apps/desktop/electron/transport.ts";
import { createWindowAsks } from "../apps/desktop/electron/window-asks.ts";
import { buildPairingLink } from "../src/pairing.ts";
import type { ConversationInfo } from "../src/protocol.ts";
import { scratch } from "./helpers.ts";

function setup() {
  const did: unknown[] = [];
  const app = new EventEmitter();
  const links = createAppLinks({
    app,
    parsePairing: parseSafePairingLink,
    openPairLink: () => did.push("pair"),
    openConversation: (id) => did.push(id),
    openNewTask: (task) => did.push(task),
  });
  const open = (url: string) => app.emit("open-url", { preventDefault() {} }, url);
  const drop = (file: string) => app.emit("open-file", { preventDefault() {} }, file);
  return { did, links, open, drop };
}

test("from outside only a pairing, a task, an assistant and a new task open: no file of the host, no page of the web", () => {
  const { did, links, open } = setup();
  for (const url of ["gooko://fs?path=%2Fetc%2Fhosts", `gooko://files/${"a".repeat(64)}`, "gooko://run?prompt=x", "https://example.com/tasks/s_1"]) open(url);
  assert.deepEqual(did, []);
  open(buildPairingLink({ v: 1, urls: ["wss://192.168.1.3:4801"], fp: "AB".repeat(32), code: "ABCD1234" }));
  open("gooko://assistants/main_u1");
  assert.equal(links.openFrom(["gooko", "--flag", "gooko://tasks/s_1"]), true);
  assert.equal(links.openFrom(["gooko", "--flag"]), false);
  assert.deepEqual(did, ["pair", "main_u1", "s_1"]);
});

test("files dropped on the Dock icon together make one new task, and a folder among them is left out", (ctx) => {
  ctx.mock.timers.enable({ apis: ["setTimeout"] });
  const { did, drop } = setup();
  const dir = scratch("gooko-dock-");
  mkdirSync(join(dir, "folder"));
  for (const name of ["a.txt", "b.pdf"]) writeFileSync(join(dir, name), "hello");
  // An alias that leads to itself is an error to look at, not a file that is missing.
  symlinkSync(join(dir, "loop"), join(dir, "loop"));
  for (const name of ["a.txt", "folder", "loop", "b.pdf", "gone"]) drop(join(dir, name));
  ctx.mock.timers.tick(1_000);
  assert.deepEqual(did, [{ prompt: "", files: ["a.txt", "b.pdf"].map((name) => ({ path: join(dir, name), name, size: 5, type: "" })) }]);
  drop(join(dir, "folder"));
  ctx.mock.timers.tick(1_000);
  assert.equal(did.length, 1);
});

test("a window that is still loading is told what was asked for last, and nothing it has taken", () => {
  const told: unknown[] = [];
  const webContents = Object.assign(new EventEmitter(), { isLoading: () => true });
  const asks = createWindowAsks({
    paired: () => true,
    reveal: () => ({ webContents }) as never,
    toRenderer: (channel, ...payload) => told.push([channel, ...payload]),
  });
  asks.openConversation("s_1");
  asks.openConversation("s_2");
  asks.openNewTask({ prompt: "Fix it" });
  assert.deepEqual(asks.waiting(), { select: "s_2", newTask: { prompt: "Fix it" } });
  asks.taken("newTask");
  webContents.emit("did-finish-load");
  assert.deepEqual(told, [["gooko:select", "s_2"]]);
});

test("what is asked for before there is a server brings the window forward and waits: the last one only, and it opens once", () => {
  const state = { paired: false, revealed: 0 };
  const told: unknown[] = [];
  const window = { webContents: { isLoading: () => false } } as never;
  const reveal = () => {
    state.revealed++;
    return window;
  };
  const asks = createWindowAsks({ paired: () => state.paired, reveal, toRenderer: (channel, ...payload) => told.push([channel, ...payload]) });
  asks.openConversation("s_1");
  asks.openNewTask({ prompt: "Fix it", project: "app" });
  assert.deepEqual([told, asks.waiting(), state.revealed], [[], {}, 2]);
  state.paired = true;
  asks.openAsked();
  asks.openAsked();
  assert.deepEqual(told, [["gooko:newTask", { prompt: "Fix it", project: "app" }]]);
});

test("the Dock lists the conversations something happened in last, without the runs of schedules", () => {
  const rows = Array.from({ length: 8 }, (_, n) => ({ id: `s_${n}`, kind: "session", title: `Task ${n}`, updatedAt: n }));
  const run = { id: "r_1", kind: "run", title: "Every morning", updatedAt: 100 };
  const main = { id: "main_u1", kind: "main", title: "Gooko", updatedAt: 6.5 };
  const listed = dockConversations([...rows, run, main] as unknown as ConversationInfo[]);
  assert.deepEqual(
    listed.map((c) => c.id),
    ["s_7", "main_u1", "s_6", "s_5", "s_4"],
  );
});
