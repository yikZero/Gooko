// What the host sends of a conversation never starts inside a turn (src/shared/turn-start.ts): a coding turn is often
// longer than a page, and a window cut into it showed the steps without the message that asked for them. The desktop's
// render window follows the same rule (renderWindow.ts).
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { WINDOW_OPEN_OVER } from "../apps/desktop/src/views/conversation/renderWindow.ts";
import { ConversationHost } from "../src/conversations.ts";
import { gookoHome } from "../src/home.ts";
import type { ProjectedEntry, ServerMessage } from "../src/protocol.ts";
import { opensTurn, TURN_REACH_MAX } from "../src/shared/turn-start.ts";
import { scratch, TEST_MAIN, TEST_USER, testStore } from "./helpers.ts";

type Raw = { id: string };
let n = 0;
const user = (text: string, key?: string): Raw =>
  ({ id: `u${++n}`, type: "message", message: { role: "user", content: [{ type: "text", text: key ? `<!--gooko:cmd ${key}-->\n${text}` : text }] } }) as Raw;
const step = (): Raw => ({ id: `a${++n}`, type: "message", message: { role: "assistant", content: [{ type: "text", text: "step" }] } }) as Raw;
const steps = (count: number): Raw[] => Array.from({ length: count }, step);

function setup(name: string) {
  const dir = scratch(name);
  const store = testStore(`${dir}/app.sqlite`);
  after(() => store.close());
  store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "c1", kind: "session", cwd: dir, title: "S" });
  const host = new ConversationHost(gookoHome({ GOOKO_HOME: dir }), store, { model: "test/mock" });
  const snapshotEntries = (): readonly ProjectedEntry[] => (host.snapshot("c1") as Extract<ServerMessage, { t: "snapshot" }>).entries;
  return { store, host, snapshotEntries };
}

const seqs = (entries: readonly ProjectedEntry[]) => [entries[0]?.seq, entries.at(-1)?.seq, entries.length];

test("a snapshot of a turn longer than a page starts at the message that began it, in one run of seq", () => {
  const { store, snapshotEntries } = setup("aligned-snapshot");
  // As a session an assistant opened: a turn or two, then the task and 76 steps of work on it.
  store.appendEntries("c1", [user("hi"), step(), user("align the KYT screen"), ...steps(77)]);
  const entries = snapshotEntries();
  assert.deepEqual(seqs(entries), [3, 80, 78]);
  assert.equal(entries[0]?.kind, "user");
  // A short conversation, or one whose last page starts at a turn, is sent as before.
  store.appendEntries("c1", [user("next"), ...steps(49)]);
  assert.deepEqual(seqs(snapshotEntries()), [81, 130, 50]);
});

test("a window does not start at a reply to questions, and does start at a trigger that woke the agent", () => {
  const { store, snapshotEntries } = setup("aligned-kinds");
  store.recordCommand("k-ans", "c1", { type: "answer", request: "q1", answers: [] }, { origin: "owner", intent: "answer" });
  store.recordCommand("k-job", "c1", { type: "prompt", message: "job done" }, { origin: "system", intent: "job" });
  // The owner's task, the agent asks, the owner answers, the turn goes on past a page.
  store.appendEntries("c1", [user("task"), ...steps(9), user("yes", "k-ans"), ...steps(60)]);
  assert.deepEqual(seqs(snapshotEntries()), [1, 71, 71]);
  // A background job wakes it: its turn begins at the job's trigger.
  store.appendEntries("c1", [user("job done", "k-job"), ...steps(60)]);
  const entries = snapshotEntries();
  assert.deepEqual(seqs(entries), [72, 132, 61]);
  assert.equal(entries[0]?.kind, "trigger");
});

test("a window starts at a job or a PR follow-up that woke the agent, stored as a shown custom message", () => {
  const { store, snapshotEntries } = setup("aligned-custom");
  const wake = (customType: string, display: boolean): Raw =>
    ({ id: `w${++n}`, type: "custom_message", customType, display, content: [{ type: "text", text: "done" }], details: {} }) as Raw;
  store.appendEntries("c1", [user("task"), ...steps(9), wake("gooko-job", true), ...steps(60)]);
  const entries = snapshotEntries();
  assert.deepEqual([seqs(entries), entries[0]?.kind], [[11, 71, 61], "trigger"]);
  // One kept from the model and the apps (`display: false`) begins nothing: the window reaches past it.
  store.appendEntries("c1", [wake("gooko-pr-follow", true), ...steps(9), wake("gooko-job", false), ...steps(60)]);
  assert.deepEqual(seqs(snapshotEntries()), [72, 142, 71]);
});

test("a window starts at the results that woke the assistant, whose turn's head says so, and not at other notes", () => {
  const { store, snapshotEntries } = setup("aligned-results");
  const notes = (details: object): Raw =>
    ({ id: `n${++n}`, type: "custom_message", customType: "gooko-notes", display: true, content: [{ type: "text", text: "[Gooko notes]" }], details }) as Raw;
  const cards = [{ kind: "session", conversationId: "s-1", title: "Fix login", state: "done", at: 1, reply: "Done." }];
  store.appendEntries("c1", [user("task"), ...steps(9), notes({ cards }), ...steps(60)]);
  const entries = snapshotEntries();
  assert.deepEqual([seqs(entries), entries.map(opensTurn).indexOf(true)], [[11, 71, 61], 0]);
  store.appendEntries("c1", [user("next"), ...steps(9), notes({}), ...steps(60)]);
  assert.deepEqual(seqs(snapshotEntries()), [72, 142, 71]);
});

test("a turn longer than the reach is cut where the page is, and its start comes with the page that can reach it", () => {
  const { store, host, snapshotEntries } = setup("aligned-long");
  store.appendEntries("c1", [user("task"), ...steps(600)]);
  assert.deepEqual(seqs(snapshotEntries()), [552, 601, 50]);
  assert.deepEqual(seqs(host.history("c1", 552, 64)), [488, 551, 64]);
  // A page reaches back at most TURN_REACH_MAX entries from its newest one.
  assert.deepEqual(seqs(host.history("c1", TURN_REACH_MAX + 2, 64)), [TURN_REACH_MAX - 62, TURN_REACH_MAX + 1, 64]);
  assert.deepEqual(seqs(host.history("c1", TURN_REACH_MAX + 1, 64)), [1, TURN_REACH_MAX, TURN_REACH_MAX]);
});

test("a history page that cuts into a turn reaches back to where it began", () => {
  const { store, host } = setup("aligned-history");
  store.appendEntries("c1", [user("one"), ...steps(9), user("two"), ...steps(99), user("three"), ...steps(9)]);
  // The page of 64 above seq 111 would start at seq 47, inside the turn that began at seq 11.
  const page = host.history("c1", 111, 64);
  assert.deepEqual(seqs(page), [11, 110, 100]);
  assert.equal(page[0]?.kind, "user");
});

/** A message of the model's that calls `calls` tools, and their results. */
const round = (calls: number, output = "ok"): Raw[] => {
  const ids = Array.from({ length: calls }, () => `call${++n}`);
  const content = ids.map((id) => ({ type: "toolCall", id, name: "bash", arguments: { command: "ls" } }));
  const message = { id: `a${++n}`, type: "message", message: { role: "assistant", content } } as Raw;
  const result = (id: string) =>
    ({ id: `r${++n}`, type: "message", message: { role: "toolResult", toolCallId: id, toolName: "bash", content: [{ type: "text", text: output }] } }) as Raw;
  return [message, ...ids.map(result)];
};
const callsWithoutResult = (entries: readonly ProjectedEntry[]) => {
  const results = new Set(entries.flatMap((entry) => (entry.kind === "tool_result" ? [entry.callId] : [])));
  return entries.flatMap((entry) => (entry.kind === "assistant" ? entry.parts : [])).filter((part) => part.type === "tool_call" && !results.has(part.callId));
};

test("the page a search result opens holds the turns at both its ends whole, and says what lies beyond", () => {
  const { store, host } = setup("aligned-around");
  store.appendEntries("c1", [user("one"), ...steps(9), user("two"), ...steps(59), user("three"), ...steps(9)]);
  const around = (seq: number, before: number, after: number) => {
    const { entries, hasOlder, hasNewer } = host.historyAround("c1", seq, before, after);
    return [...seqs(entries), hasOlder, hasNewer];
  };
  assert.deepEqual(around(40, 5, 5), [11, 70, 60, true, true]);
  assert.deepEqual(around(5, 2, 2), [1, 10, 10, false, true]);
  assert.deepEqual(around(75, 1, 1), [71, 80, 10, true, false]);
});

test("a page that ends inside a long turn ends after the results of its calls, also when it is cut by size", () => {
  const { store, host } = setup("aligned-around-long");
  store.appendEntries("c1", [user("task"), ...Array.from({ length: 60 }, () => round(5)).flat()]);
  for (const after of [0, 1, 2, 3, 4, 5, 6]) {
    const { entries, hasNewer } = host.historyAround("c1", 152, 3, after);
    assert.deepEqual([callsWithoutResult(entries), hasNewer], [[], true], `${after} after`);
  }
  // What is noted while the calls run stands between their results.
  store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "c3", kind: "session", cwd: "/", title: "S" });
  const note = () => ({ id: `n${++n}`, type: "custom", customType: "note", data: {} }) as Raw;
  store.appendEntries("c3", [user("task"), ...Array.from({ length: 40 }, () => round(3).flatMap((entry) => [entry, note()])).flat()]);
  for (const after of [0, 1, 2, 3, 4, 5, 6, 7]) {
    assert.deepEqual(callsWithoutResult(host.historyAround("c3", 50, 3, after).entries), [], `${after} after, with notes`);
  }
  // Results of 30 KB and a page of 4 MiB: about 140 of the 180 that the turn reaches to.
  store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "c2", kind: "session", cwd: "/", title: "S" });
  store.appendEntries("c2", [user("task"), ...Array.from({ length: 30 }, () => round(5, "x".repeat(31_000))).flat(), user("next")]);
  const { entries, hasNewer } = host.historyAround("c2", 3, 1, 1);
  assert.ok(entries.length < 181 && hasNewer, `${entries.length} entries`);
  assert.deepEqual(callsWithoutResult(entries), []);
});

test("the host and the desktop agree on where a turn begins, and the host never sends more than the desktop opens whole", () => {
  assert.ok(TURN_REACH_MAX <= WINDOW_OPEN_OVER, "a window the host aligned would be cut again by the render window");
  assert.equal(opensTurn({ kind: "user" }), true);
  assert.equal(opensTurn({ kind: "trigger" }), true);
  assert.equal(opensTurn({ kind: "user", answers: [{ answer: "yes" }] }), false);
  for (const kind of ["assistant", "tool_result", "hidden", "notice", "compaction"]) assert.equal(opensTurn({ kind }), false, kind);
});
