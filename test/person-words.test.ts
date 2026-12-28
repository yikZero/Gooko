// The person's own words an assistant hands on with its brief: one text for the model, two messages for people, on
// every way it reaches them (src/shared/person-words.ts).
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type TestContext, test } from "node:test";
import { extractSearchIndexFields } from "../apps/desktop/electron/history-search.ts";
import { sendingEntry } from "../apps/desktop/src/views/conversation/sendingEcho.ts";
import { Handoff } from "../src/conversation-handoff.ts";
import { type PreparedCommand, prepareCommandInput } from "../src/conversation-input.ts";
import { projectEntries } from "../src/entry-projection-batch.ts";
import { fitProjectedEntry } from "../src/entry-projection-fit.ts";
import { Transcript } from "../src/export/markdown.ts";
import type { FileObject } from "../src/protocol.ts";
import { Store } from "../src/store.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore } from "./helpers.ts";

const BRIEF = "Fix the save button.\n\n- Safari only";
// A line like the one that parts two messages for the model stays in the message it was written in.
const SAID = ["The save button does nothing,\nonly in Safari.\n\n---\n\n> it worked last week", "Leave the styles alone"];
const ALICE = { id: "a1", conversationId: `assistant_${TEST_USER}_a1`, name: "Alice" };
const PEER = { kind: "peer", assistantId: ALICE.id, conversationId: ALICE.conversationId, name: ALICE.name } as const;
const shot: FileObject = { id: "a".repeat(64), name: "shot.png", mediaType: "image/png", size: 10 };
/** What the model gets, and what an earlier version stored as the message. */
const forModel = (brief: string, quoted: string) =>
  `${brief}\n\n---\nYour person's own words that led to this, word for word. The brief above is your task; this is for their wording and the details a retelling loses, not for taking on parts of it the brief did not give you.\n\n${quoted}`;

/** As the host prepares and records what an assistant hands out. */
function prepare(key: string, said: readonly string[] | undefined, files: readonly FileObject[] = []): PreparedCommand {
  const command = { type: "prompt", message: BRIEF } as const;
  const actor = { kind: "assistant", conversationId: ALICE.conversationId } as const;
  const home = { root: "/tmp", sessionsDir: "/tmp/sessions" };
  const meta = { origin: `assistant:${ALICE.conversationId}`, intent: "peer", details: PEER, sender: { ...ALICE, kind: "assistant" }, said } as const;
  // Without the files here: their paths in the prompt need them on disk.
  const prepared = prepareCommandInput(home, key, "s1", command, actor, undefined, meta);
  return files.length ? { ...prepared, files, recordMeta: { ...prepared.recordMeta, files } } : prepared;
}

function opened(t: TestContext) {
  const root = scratch("person-words");
  const path = join(root, "app.sqlite");
  const store = testStore(path);
  t.after(() => store.close());
  store.upsertConversation({ id: "s1", kind: "session", cwd: root, title: "Save", userId: TEST_USER, ownerConversation: TEST_MAIN });
  store.files.upsertFile({ id: shot.id, sniffedType: shot.mediaType, size: shot.size ?? 0 });
  const hand = (key: string, prepared: PreparedCommand) => {
    const { said, files } = prepared;
    store.recordCommand(key, "s1", { type: "prompt", message: BRIEF, ...(files ? { files } : {}), ...(said ? { said } : {}) }, prepared.recordMeta);
    const entry = { id: `e-${key}`, type: "message", message: { role: "user", content: [{ type: "text", text: prepared.rawMessage }] } };
    store.appendEntries("s1", [entry]);
  };
  const shown = (from: Store = store) => projectEntries(testHome(root), from, "s1", from.entries("s1"));
  return { path, store, hand, shown };
}

test("the model gets the brief and the words as one text; people get them apart, the files with the words", (t) => {
  const { store, hand, shown } = opened(t);
  const both = prepare("k1", SAID, [shot]);
  assert.ok(
    both.rawMessage.includes(
      forModel(BRIEF, "> The save button does nothing,\n> only in Safari.\n> \n> ---\n> \n> > it worked last week\n> \n> ---\n> \n> Leave the styles alone"),
    ),
    both.rawMessage,
  );
  hand("k1", both);
  hand("k2", prepare("k2", undefined, [shot]));
  hand("k3", prepare("k3", undefined));
  const [words, onlyFiles, alone] = shown();
  assert.ok(words?.kind === "user" && onlyFiles?.kind === "user" && alone?.kind === "user");
  assert.deepEqual([words.text, words.said, words.peer, words.files?.length], [BRIEF, SAID, ALICE, 1]);
  assert.deepEqual([onlyFiles.text, onlyFiles.said], [BRIEF, []], "files alone are the person's too");
  assert.deepEqual([alone.text, alone.said], [BRIEF, undefined]);

  // What reads the message whole has the words, and not the line for the model.
  const onDevice = JSON.stringify(extractSearchIndexFields(words, 1));
  for (const text of [onDevice, store.commandMetaBatch(["k1"]).get("k1")?.commandMessage ?? ""]) {
    assert.match(text, /Leave the styles alone/);
    assert.doesNotMatch(text, /retelling/);
  }
  assert.equal(store.search({ query: "styles" }).messages.length, 1);
  assert.equal(store.search({ query: "retelling" }).messages.length, 0);
  const names = { person: "Bob", assistant: "Session", notice: "Gooko", stopped: "Stopped" };
  const text = new Transcript({ names, time: () => "now", linkTo: () => "files/shot.png" }).add(words);
  const at = [/## Bob/, /The save button does nothing/, /Leave the styles alone/, /files\/shot\.png/, /## Alice/, /Fix the save button/].map((part) =>
    text.search(part),
  );
  assert.ok(!at.includes(-1), text);
  assert.deepEqual(
    [...at].sort((a, b) => a - b),
    at,
  );
});

test("a message still on its way is drawn as the stored one will be", () => {
  const handoff = new Handoff();
  handoff.add(Handoff.track("k1", { type: "prompt", message: BRIEF }, prepare("k1", SAID)), false);
  const [waiting] = handoff.toPublic([]);
  const drawn = sendingEntry(waiting!);
  assert.ok(drawn.kind === "user");
  assert.deepEqual([drawn.text, drawn.said, drawn.peer], [BRIEF, SAID, ALICE]);
});

test("long words are cut like any other text of an entry", () => {
  const fitted = fitProjectedEntry({ seq: 1, id: "e1", kind: "user", text: BRIEF, peer: ALICE, said: ["x".repeat(600_000)] });
  assert.ok(fitted.kind === "user");
  assert.ok(fitted.said![0]!.length < 40_000);
});

test("a first message that could not be sent keeps the words for the next try", (t) => {
  const { store } = opened(t);
  store.upsertConversation({
    id: "s2",
    kind: "session",
    cwd: "/tmp",
    title: "Save",
    userId: TEST_USER,
    ownerConversation: TEST_MAIN,
    firstMessage: BRIEF,
    firstSaid: SAID,
  });
  assert.deepEqual(store.rawFirstPrompt("s2"), { message: BRIEF, said: SAID, files: undefined });
  store.markFirstUnsent("s2");
  assert.equal(
    store.conversation("s2")?.firstMessage,
    [BRIEF, ...SAID].join("\n\n"),
    "a person sends it again in their own name: without the line for the model",
  );
});

test("messages stored with the words in them are taken apart once, when the database is updated", (t) => {
  const { path, store, hand, shown } = opened(t);
  const old = forModel(BRIEF, "> The save button does nothing,\n> only in Safari.\n> \n> ---\n> \n> Leave the styles alone");
  hand("k1", prepare("k1", undefined));
  hand("k2", prepare("k2", undefined));
  store.upsertConversation({
    id: "s2",
    kind: "session",
    cwd: "/tmp",
    title: "Save",
    userId: TEST_USER,
    ownerConversation: TEST_MAIN,
    origin: "gooko",
    firstMessage: old,
  });
  store.recordCommand("k3", "s1", { type: "prompt", message: old }, { origin: "owner", intent: "chat" });
  const db = new DatabaseSync(path);
  t.after(() => db.close());
  db.prepare("UPDATE commands SET command = ? WHERE key = 'k1'").run(JSON.stringify({ type: "prompt", message: old, files: [shot] }));
  db.exec("ALTER TABLE conversations DROP COLUMN first_said; PRAGMA user_version = 19");

  const updated = new Store(path);
  t.after(() => updated.close());
  const said = ["The save button does nothing,\nonly in Safari.", "Leave the styles alone"];
  const [apart, plain] = shown(updated);
  assert.ok(apart?.kind === "user" && plain?.kind === "user");
  assert.deepEqual([apart.text, apart.said], [BRIEF, said]);
  assert.deepEqual([plain.text, plain.said], [BRIEF, undefined]);
  assert.deepEqual(updated.rawFirstPrompt("s2"), { message: BRIEF, said, files: undefined });
  assert.equal(updated.commandMetaBatch(["k3"]).get("k3")?.commandMessage, old, "a person's own message that quotes one stays as they wrote it");
});
