// A task named in a reply (`[title](gooko://tasks/<id>)`, src/tasks/links.ts): what its reader's apps get, and that its
// address is shown nowhere a link does not open.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { publicMessage } from "../src/conversation-queue.ts";
import { cleanPendingNoteText, projectEntry } from "../src/entry-projection.ts";
import { rewriteAssistantMarkdown } from "../src/files/projection.ts";
import { notificationWords } from "../src/push/crypto.ts";
import { extractAskQuestionsFromCall } from "../src/shared/ask-questions.ts";
import { plainPreview } from "../src/shared/plain-preview.ts";
import { parseWrapUp } from "../src/shared/wrap-up.ts";
import { linkTasks } from "../src/tasks/links.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore } from "./helpers.ts";

function setup(t: TestContext) {
  const dir = scratch("task-links-");
  const home = testHome(dir);
  const store = testStore(join(dir, "app.sqlite"));
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const conversation = { cwd: dir, userId: TEST_USER, ownerConversation: TEST_MAIN };
  store.upsertConversation({ ...conversation, id: TEST_MAIN, kind: "main", title: "Gooko" });
  store.upsertConversation({ ...conversation, id: "s-own", kind: "session", title: "[ios] Fix a|b *now*" });
  store.upsertConversation({ ...conversation, id: "s-theirs", kind: "session", title: "Secret plan", userId: "bob", ownerConversation: "main_bob" });
  const reply = (text: string) => rewriteAssistantMarkdown(home, store, store.files.db, TEST_MAIN, text, undefined).text;
  return { store, reply };
}

test("a reply's link to the reader's own task says the task's title, whatever the model called it", (t) => {
  const { reply } = setup(t);
  const link = "[\\[ios\\] Fix a\\|b \\*now\\*](gooko://tasks/s-own)";
  assert.equal(reply("Started [the **fix**](gooko://tasks/s-own)."), `Started ${link}.`);
  assert.equal(reply("[](gooko://tasks/s-own) <gooko://tasks/s-own>"), `${link} ${link}`);
  assert.equal(reply("| task |\n|---|\n| [x](gooko://tasks/s-own) |"), `| task |\n|---|\n| ${link} |`);
  assert.equal(reply("`[x](gooko://tasks/s-own)`"), "`[x](gooko://tasks/s-own)`");
});

test("a link to another person's task or to none leaves only the model's words, the same for both", (t) => {
  const { reply } = setup(t);
  assert.equal(reply("See [the **plan**](gooko://tasks/s-theirs) and [the **plan**](gooko://tasks/s-none)."), "See the **plan** and the **plan**.");
  assert.doesNotMatch(reply("<gooko://tasks/s-theirs> ![x](gooko://tasks/s-theirs)"), /Secret|\]\(gooko/);
});

test("a link to a task takes no more than itself, whatever stands right behind it", (t) => {
  const { reply } = setup(t);
  const defined = (id: string) => `\n\n[1]: gooko://tasks/${id}`;
  assert.match(reply(`![alt][1][more](https://example.com)${defined("s-theirs")}`), /^alt\[more\]\(https:\/\/example\.com\)/);
  const next = '<a href="https://example.com">b</a>';
  assert.ok(reply(`<a href="gooko://tasks/s-own">a ${next}`).endsWith(next));
  assert.ok(reply(`<a href="gooko://tasks/s-theirs">a ${next}`).endsWith(next));
  const twice = '<a href="https://example.com" href="gooko://tasks/s-own">text</a>';
  assert.equal(reply(twice), twice);
});

test("a link to a task counts however it is written: a name of its own, HTML, an image, an address in disguise", (t) => {
  const { store, reply } = setup(t);
  const link = "[\\[ios\\] Fix a\\|b \\*now\\*](gooko://tasks/s-own)";
  const html = '<a href="gooko://tasks/s-own">&#91;ios&#93; Fix a&#124;b &#42;now&#42;</a>';
  const cases: readonly [written: (id: string) => string, own: string, others: string][] = [
    [(id) => `See [the **fix**][1], [1] and [1][].\n\n[1]: gooko://tasks/${id}`, `See ${link}, ${link} and ${link}.`, "See the **fix**, 1 and 1."],
    [(id) => `See ![the fix][1] and ![1].\n\n[1]: gooko://tasks/${id}`, `See ${link} and ${link}.`, "See the fix and 1."],
    [(id) => `See ![the fix](gooko://tasks/${id} "x").`, `See ${link}.`, "See the fix."],
    [(id) => `See <a href="gooko://tasks/${id}">the **fix**</a>.`, `See ${html}.`, "See the **fix**."],
    [(id) => `<div>\n<a class=x href='gooko://tasks/${id}'>the fix</a>\n</div>`, `<div>\n${html}\n</div>`, "<div>\nthe fix\n</div>"],
    [(id) => `See <img alt="the fix" src="gooko://tasks/${id}">.`, `See ${html}.`, "See the fix."],
    [(id) => `See [the fix](gooko&#58;//tasks/${id}) and [it](gooko\\://t&#97;sks/${id}).`, `See ${link} and ${link}.`, "See the fix and it."],
  ];
  // A reply's links go through the one that knows files too, a summary's and a card's through the other.
  for (const read of [reply, (text: string) => linkTasks(store, TEST_MAIN, text)]) {
    for (const [written, own, others] of cases) {
      const upTo = (text: string) => text.split("\n\n[1]:")[0];
      assert.equal(upTo(read(written("s-own"))), own);
      assert.equal(upTo(read(written("s-theirs"))), others);
      assert.doesNotMatch(read(written("s-theirs")), /s-theirs|Secret/);
    }
  }
});

test("a task linked in a run's card, a routine's result or a summary is checked for its reader too", (t) => {
  const { store } = setup(t);
  const text = "[a](gooko://tasks/s-own) [b](gooko://tasks/s-theirs)";
  const shown = "[\\[ios\\] Fix a\\|b \\*now\\*](gooko://tasks/s-own) b";
  const project = (entry: Record<string, unknown>) =>
    projectEntry({ seq: 1, entryId: "e", entry: { id: "e", ...entry } }, { longTerm: false, store, conversationId: TEST_MAIN });
  const card = { kind: "session", conversationId: "s-own", title: "Build", state: "done", at: 1, reply: text, embeddedFileIds: [], galleryIds: [] };
  const notes = project({ type: "custom_message", customType: "gooko-notes", display: true, content: "[Gooko notes]", details: { cards: [card] } });
  assert.ok(notes.kind === "notice" && notes.notice.kind === "notes");
  assert.equal(notes.notice.cards?.[0]?.reply, shown);
  assert.equal(notes.notice.cards?.[0]?.preview, "[ios] Fix a|b *now* b");
  const summary = project({ type: "compaction", summary: text });
  assert.equal(summary.kind === "compaction" && summary.summary, shown);
});

test("a task's address is in no notification, preview or to-do line", () => {
  const text = "Merged [\\[ios\\] Fix](gooko://tasks/s-own)";
  assert.deepEqual(notificationWords(text, text), { title: "Merged [ios] Fix", body: "Merged [ios] Fix" });
  assert.equal(plainPreview(text), "Merged [ios] Fix");
  const wrapUp = parseWrapUp({ todo: "Look at [the fix](gooko://tasks/s-own)" });
  assert.equal(wrapUp.ok && wrapUp.value.todo, "Look at the fix");
});

test("a waiting message, a note and a question name a task without its address", () => {
  const link = "[\\[ios\\] Fix](gooko://tasks/s-own)";
  const waiting = { id: "q", mode: "steer" as const, createdAt: 1, rawMessage: "" };
  assert.equal(publicMessage({ ...waiting, intent: "peer", text: `See ${link}` } as never).text, "See [ios] Fix");
  assert.equal(publicMessage({ ...waiting, intent: "job", text: `See ${link}` } as never).trigger?.body, "See [ios] Fix");
  assert.equal(cleanPendingNoteText(`See ${link}`), "See [ios] Fix");
  const [asked] = extractAskQuestionsFromCall({
    id: "c",
    name: "ask_user",
    arguments: { questions: [{ question: `Close ${link}?`, options: [{ label: "Yes" }, { label: "No" }] }] },
  });
  assert.equal(asked?.question, "Close [ios] Fix?");
});

test("a review quoted in a pull request's trigger cannot link to a task its reader does not have", (t) => {
  const { store } = setup(t);
  const details = {
    kind: "pr_follow",
    prNumbers: [],
    failedChecks: 0,
    hasConflict: false,
    commentCount: 1,
    summaryBody: "> see [this](gooko://tasks/s-theirs)",
  };
  const entry = projectEntry(
    {
      seq: 1,
      entryId: "e",
      origin: "system",
      intent: "pr_follow",
      entry: { id: "e", type: "message", message: { role: "user", content: [{ type: "text", text: "Handle it." }] } },
    },
    { longTerm: false, store, conversationId: TEST_MAIN, cmdMeta: { details } as never },
  );
  assert.equal(entry.kind === "trigger" && entry.body, "> see this");
});
