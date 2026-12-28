// The person's own words an assistant hands on with its brief: one text for the model, two messages for people, on
// every way it reaches them (src/shared/person-words.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { extractSearchIndexFields } from "../apps/desktop/electron/history-search.ts";
import { sendingEntry } from "../apps/desktop/src/views/conversation/sendingEcho.ts";
import { Handoff } from "../src/conversation-handoff.ts";
import { prepareCommandInput } from "../src/conversation-input.ts";
import { projectEntry } from "../src/entry-projection.ts";
import { fitProjectedEntry } from "../src/entry-projection-fit.ts";
import { Transcript } from "../src/export/markdown.ts";
import type { FileObject } from "../src/protocol.ts";
import { extractSearchArtifacts } from "../src/search.ts";
import { briefWithPersonWords, MESSAGE_BREAK, splitPersonWords } from "../src/shared/person-words.ts";
import { extractPreview } from "../src/store-format.ts";

const BRIEF = "Fix the save button.\n\n- Safari only";
const FIRST = "The save button does nothing,\nonly in Safari.\n\n> it worked last week";
const SECOND = "Leave the styles alone";
const HANDED = briefWithPersonWords(BRIEF, [FIRST, SECOND].join(MESSAGE_BREAK));
const ALICE = { id: "a1", conversationId: "assistant_u1_a1", name: "Alice" };
const shot: FileObject = { id: "a".repeat(64), name: "shot.png", mediaType: "image/png", size: 10 };

function stored(message: string, intent: "peer" | "chat", files: readonly FileObject[] = []) {
  const origin = intent === "peer" ? (`assistant:${ALICE.conversationId}` as const) : "owner";
  const entry = { id: "e1", type: "message", message: { role: "user", content: message } };
  const projected = projectEntry(
    { seq: 1, entryId: "e1", entry, origin, intent },
    {
      longTerm: false,
      resolvePeer: () => ALICE,
      fileRefs: files.map((file, id) => ({
        id,
        fileId: file.id,
        conversationId: "s1",
        entryId: "e1",
        role: "upload",
        name: file.name,
        mediaType: file.mediaType,
        target: null,
        sourcePath: null,
        createdAt: 1,
        file: { id: file.id, sniffedType: file.mediaType, size: file.size, width: null, height: null, durationMs: null, frames: null, createdAt: 1 },
      })),
    },
  );
  assert.ok(projected.kind === "user");
  return projected;
}

test("what goes together for the model comes apart as it was, whatever the person wrote", () => {
  for (const said of [[FIRST], [FIRST, SECOND], ["one line\n"], [HANDED, SECOND]]) {
    const { brief, said: back } = splitPersonWords(briefWithPersonWords(BRIEF, said.join(MESSAGE_BREAK)));
    assert.equal(brief, BRIEF);
    // Words that hold such a message themselves keep its text, split at the breaks inside it.
    assert.equal(back.join(MESSAGE_BREAK), said.join(MESSAGE_BREAK).trimEnd());
  }
  for (const plain of [BRIEF, `${BRIEF}\n\n---\nNotes\n\n> quoted`, `${HANDED}\nand more`])
    assert.deepEqual(splitPersonWords(plain), { brief: plain, said: [] });
});

test("a stored message shows the brief as the assistant's, the words and files as the person's", () => {
  const entry = stored(HANDED, "peer", [shot]);
  assert.equal(entry.text, BRIEF);
  assert.deepEqual(entry.said, [FIRST, SECOND]);
  assert.equal(entry.files?.length, 1);

  const onlyFiles = stored(BRIEF, "peer", [shot]);
  assert.deepEqual(onlyFiles.said, [], "files alone are the person's too");
  assert.ok(!("said" in stored(BRIEF, "peer")), "a brief that went alone");

  const pasted = stored(HANDED, "chat", [shot]);
  assert.equal(pasted.text, HANDED, "a person's message that quotes one stays theirs, whole");
  assert.equal(pasted.said, undefined);
});

test("long words are cut like any other text of an entry", () => {
  const long = stored(briefWithPersonWords(BRIEF, "x".repeat(600_000)), "peer");
  const fitted = fitProjectedEntry(long);
  assert.ok(fitted.kind === "user");
  assert.ok(fitted.said![0]!.length < 40_000);
});

test("a message still on its way is drawn as the stored one will be", () => {
  const handoff = new Handoff();
  const command = { type: "prompt", message: HANDED } as const;
  handoff.add(
    "k1",
    command,
    prepareCommandInput({ root: "/tmp", sessionsDir: "/tmp/sessions" }, "k1", "s1", command, { kind: "assistant", conversationId: ALICE.conversationId }),
    false,
  );
  const [waiting] = handoff.toPublic([]);
  assert.equal(waiting!.text, BRIEF);
  assert.deepEqual(waiting!.said, [FIRST, SECOND]);
  const drawn = sendingEntry(waiting!);
  assert.ok(drawn.kind === "user");
  assert.deepEqual([drawn.text, drawn.said, drawn.peer], [BRIEF, [FIRST, SECOND], { ...ALICE, id: ALICE.conversationId, name: ALICE.conversationId }]);
});

test("search and previews hold the words, not the line written for the model", () => {
  const message = { id: "e1", type: "message", message: { role: "user", content: HANDED } };
  const onHost = extractSearchArtifacts(message, { commandMessage: HANDED })
    .docs.map((doc) => doc.plainText)
    .join("\n");
  const onDevice = extractSearchIndexFields(stored(HANDED, "peer"), 1);
  for (const text of [onHost, JSON.stringify(onDevice)]) {
    assert.match(text, /only in Safari/);
    assert.match(text, /Leave the styles alone/);
    assert.doesNotMatch(text, /retelling/);
  }
  assert.doesNotMatch(extractPreview(message, briefWithPersonWords("Go.", SECOND))!.text, /retelling/);
});

test("an export says whose words they are", () => {
  const names = { person: "Bob", assistant: "Session", notice: "Gooko", stopped: "Stopped" };
  const transcript = new Transcript({ names, time: () => "now", linkTo: () => "files/shot.png" });
  const text = transcript.add(stored(HANDED, "peer", [shot]));
  const at = [/## Bob/, /The save button does nothing/, /Leave the styles alone/, /files\/shot\.png/, /## Alice/, /Fix the save button/].map((part) =>
    text.search(part),
  );
  assert.ok(!at.includes(-1), text);
  assert.deepEqual(
    [...at].sort((a, b) => a - b),
    at,
  );
});
