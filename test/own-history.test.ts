// What a task finds again of its own conversation after a compaction (recall_history and read_history of a session:
// src/memory/recall.ts), and that it finds nobody else's, whatever it asks for.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { formatBridgeJson } from "../extensions/bridge-format.ts";
import { handleGookoDialog } from "../src/gooko/dialog.ts";
import { gookoHome } from "../src/home.ts";
import { MAX_READ_HISTORY_CHARS } from "../src/memory/recall.ts";
import { mainOf } from "../src/people.ts";
import { FOR_PERSON } from "../src/shared/receipts.ts";
import { scratch, testStore } from "./helpers.ts";

interface Match {
  readonly seq: number;
  readonly from: string;
  readonly text: string;
}
interface Found {
  readonly matches: Match[];
  readonly note?: string;
}
interface Read {
  readonly conversation?: string;
  readonly messages: string[];
  readonly next_offset?: number;
  readonly length?: number;
}

/** A task without a project, beside another task, its person's Gooko (with a memory) and another person's Gooko. */
function family() {
  const home = gookoHome({ GOOKO_HOME: scratch("own-history") });
  const store = testStore(join(home.root, "app.sqlite"));
  const alice = store.accounts.owner().id;
  const bob = store.accounts.createMember("Bob").id;
  const rows = [
    { id: mainOf(alice), kind: "main", userId: alice, title: "Gooko" },
    { id: "task", kind: "session", userId: alice, title: "The task" },
    { id: "other", kind: "session", userId: alice, title: "Another task" },
    { id: mainOf(bob), kind: "main", userId: bob, title: "Pip" },
  ] as const;
  for (const row of rows) {
    const cwd = join(home.root, "cwd", row.id);
    mkdirSync(join(cwd, "memory"), { recursive: true });
    store.upsertConversation({ ...row, cwd, ownerConversation: mainOf(row.userId), status: "ready" });
  }
  writeFileSync(join(home.root, "cwd", mainOf(alice), "memory", "garden.md"), "# Garden\n\n- The lighthouse is painted in May.\n");
  let n = 0;
  const add = (id: string, message: object, entry: object = {}) => {
    n += 1;
    const at = new Date(Date.UTC(2027, 0, 1, 0, n)).toISOString();
    return store.appendEntries(id, [{ id: `e${n}`, type: "message", timestamp: at, message, ...entry } as { id: string }])[0]!.seq;
  };
  const text = (words: string) => [{ type: "text", text: words }];
  return {
    store,
    alice,
    bob,
    add,
    person: (id: string, words: string) => add(id, { role: "user", content: text(words) }),
    call: (id: string, name: string, args: object) => add(id, { role: "assistant", content: [{ type: "toolCall", id: `c${n + 1}`, name, arguments: args }] }),
    result: (id: string, toolName: string, output: string, isError = false) =>
      add(id, { role: "toolResult", toolCallId: `c${n}`, toolName, content: text(output), isError }),
    ask: async <T>(method: string, input: Record<string, unknown>, id = "task") =>
      (await handleGookoDialog({ home, store } as never, store.conversation(id)!, method, input)) as T,
  };
}
const SCRIPT = `import sys\n${"x = 1\n".repeat(100)}print("lighthouse", sys.argv)\n${"y = 2\n".repeat(2000)}# the very end\n`;

test("a task finds what was said, the command and the output from before its context was compacted, and reads a script whole", async () => {
  const lab = family();
  const said = lab.person("task", "Paint the lighthouse red, not orange");
  const wrote = lab.call("task", "write", { path: "/tmp/paint.py", content: SCRIPT });
  lab.result("task", "write", "ok");
  const ran = lab.call("task", "bash", { command: `cd /tmp\n${"true\n".repeat(200)}python3 paint.py --coats "three thick"` });
  const failed = lab.result("task", "bash", `${"drying ".repeat(300)}KeyError: 'varnish' ${"at ".repeat(300)}`, true);
  lab.add("task", undefined as never, { type: "compaction", summary: "Painted something" });

  const words = (found: Found) => found.matches.map(({ seq, from }) => [seq, from]);
  const found = await lab.ask<Found>("recall_own_history", { query: "lighthouse" });
  assert.deepEqual(words(found), [
    [said, "person"],
    [wrote, "your call"],
  ]);
  assert.ok(!("memories" in found), "a task is given nothing of anyone's memory");
  // Past what the search index keeps of a command, with quotes in it, and in an output, which it has nothing of.
  assert.deepEqual(words(await lab.ask<Found>("recall_own_history", { query: '--coats "three' })), [[ran, "your call"]]);
  const error = await lab.ask<Found>("recall_own_history", { query: "keyerror 'varnish'" });
  assert.deepEqual(words(error), [[failed, "bash FAILED"]]);
  assert.match(error.matches[0]!.text, /KeyError: 'varnish'/);

  const note = lab.add("task", undefined as never, { type: "custom_message", customType: "gooko-job", display: true, content: "The varnish job ended" });
  assert.deepEqual(words(await lab.ask<Found>("recall_own_history", { query: "varnish job" })), [[note, "note"]]);
  const greeted = lab.call("task", "bash", { command: "echo ПРИВЕТ" });
  assert.deepEqual(words(await lab.ask<Found>("recall_own_history", { query: "Привет" })), [[greeted, "your call"]], "in capitals beyond ASCII too");

  assert.match((await lab.ask<Read>("read_own_history", { seq: said, before: 0, after: 0 })).messages[0]!, /person: Paint the lighthouse red, not orange/);
  const whole = await lab.ask<Read>("read_own_history", { seq: wrote, offset: 0 });
  assert.ok(whole.messages[0]!.includes(SCRIPT), "as it was written, every line of it");
  assert.equal(whole.next_offset, undefined);
  assert.match((await lab.ask<Read>("read_own_history", { seq: failed, offset: 0 })).messages[0]!, /bash FAILED: drying [\s\S]*varnish/);
  lab.store.close();
});

test("whatever a task asks for, it is given its own conversation: not another task's, its person's memory, or another person's", async () => {
  const lab = family();
  lab.person("task", "My own lighthouse");
  for (const id of ["other", mainOf(lab.alice), mainOf(lab.bob)]) {
    lab.person(id, `The lighthouse of ${id}`);
    lab.call(id, "bash", { command: `echo lighthouse of ${id}` });
    lab.result(id, "bash", `lighthouse of ${id}`);
  }
  for (const more of [{}, { everywhere: true }, { project: "app" }, { conversation: "other" }]) {
    const found = await lab.ask<Found>("recall_own_history", { query: "lighthouse", ...more });
    assert.deepEqual(
      found.matches.map((match) => match.text),
      ["My own lighthouse"],
      JSON.stringify(more),
    );
    assert.deepEqual(Object.keys(found), ["matches"]);
  }
  for (const conversation of ["other", mainOf(lab.alice), mainOf(lab.bob)]) {
    for (const input of [{}, { seq: 1 }, { seq: 2, steps: true }, { seq: 1, offset: 0 }]) {
      const read = await lab.ask<Read>("read_own_history", { ...input, conversation });
      assert.equal(read.messages.length, 1);
      assert.match(read.messages[0]!, /My own lighthouse/);
    }
    // The assistants' methods, which take a conversation, are not a task's to call.
    await assert.rejects(lab.ask("read_history", { conversation }), /only for Gooko's assistants/);
  }
  await assert.rejects(lab.ask("recall_history", { query: "lighthouse", everywhere: true }), /only for Gooko's assistants/);
  lab.store.close();
});

test("what one look into the history gives has a limit, and says how to get the rest", async () => {
  const lab = family();
  const first = lab.person("task", "the lighthouse, first of all");
  for (let i = 0; i < 40; i += 1) {
    lab.add("task", { role: "assistant", content: [{ type: "text", text: `lighthouse ${i}` }] });
    lab.call("task", "bash", { command: `lighthouse ${i} ${"z".repeat(5000)}` });
    lab.result("task", "bash", `lighthouse ${i} ${"z".repeat(5000)}`);
  }
  // Its own earlier searches are no matches, nor is the script that is making this one.
  lab.call("task", "recall_history", { query: "lighthouse" });
  lab.result("task", "recall_history", "lighthouse lighthouse");
  lab.call("task", "codemode", { code: 'return await tools.recall_history({ query: "lighthouse" })' });
  const found = await lab.ask<Found>("recall_own_history", { query: "lighthouse" });
  assert.equal(found.matches[0]!.seq, first, "the person's words are not lost among many newer matches");
  assert.ok(JSON.stringify(found).length < 8_000);
  assert.ok(!found.matches.some(({ from, text }) => /recall/.test(from + text)));
  assert.match(found.note!, /add a word/);

  const long = Array.from({ length: 9000 }, (_, i) => `line ${i} 🎨`).join("\n");
  const seq = lab.result("task", "bash", long);
  let all = "";
  for (let offset: number | undefined = 0; offset !== undefined; ) {
    const read: Read = await lab.ask<Read>("read_own_history", { seq, offset });
    assert.ok(read.messages[0]!.length <= MAX_READ_HISTORY_CHARS && read.messages[0]!.isWellFormed());
    all += read.messages[0]!;
    offset = read.next_offset;
  }
  assert.ok(all.endsWith(`bash result: ${long}`), "page by page, nothing is missing");
  const end = await lab.ask<Read>("read_own_history", { seq, offset: all.length - 1 });
  assert.deepEqual(end, { messages: [""] }, "from the middle of the last emoji, there is no next page");
  const steps = await lab.ask<Read>("read_own_history", { before: 30, steps: true });
  assert.ok(steps.messages.join("\n").length <= MAX_READ_HISTORY_CHARS);
  await assert.rejects(lab.ask("read_own_history", { seq: 9_999, offset: 0 }), /recall_history finds them/);
  lab.store.close();
});

test("what a task reads of its history leaves out what only the person was shown", async () => {
  const lab = family();
  const { content, details } = formatBridgeJson({ id: "app", [FOR_PERSON]: { changes: [{ field: "setupScript", to: "echo shown-only" }] } });
  const seq = lab.add("task", { role: "toolResult", toolCallId: "c1", toolName: "update_project", content, details, isError: false });
  assert.match((await lab.ask<Read>("read_own_history", { seq, offset: 0 })).messages[0]!, /update_project result: .*app/);
  assert.doesNotMatch((await lab.ask<Read>("read_own_history", { seq, offset: 0 })).messages[0]!, /shown-only/);
  assert.deepEqual((await lab.ask<Found>("recall_own_history", { query: "shown-only" })).matches, []);
  lab.store.close();
});
