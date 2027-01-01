// What a search finds and marks, over the same cases for the server's index and the desktop app's search without a
// connection. iOS runs them too (apps/ios/GookoTests/SearchMatchTests.swift).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { HistoryCache } from "../apps/desktop/electron/history-cache.ts";
import { TEST_MAIN, TEST_USER, testStore } from "./helpers.ts";

const CASES: readonly { readonly why: string; readonly query: string; readonly text: string; readonly marks: readonly string[] | null }[] = JSON.parse(
  readFileSync(new URL("fixtures/search-match.json", import.meta.url), "utf8"),
);

type Hit = { readonly snippet: string; readonly highlights: readonly (readonly [number, number])[] };
const marksOf = ([hit]: readonly Hit[]) => (hit ? hit.highlights.map(([from, to]) => hit.snippet.slice(from, to)) : null);

test("the server finds and marks what the shared cases say", () => {
  for (const { why, query, text, marks } of CASES) {
    const store = testStore(":memory:");
    store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "c", kind: "main", cwd: "/tmp", title: "c" });
    store.appendEntries("c", [{ id: "e1", type: "message", message: { role: "user", content: text } } as { id: string }]);
    assert.deepEqual(marksOf(store.searchIndex.search({ query, kinds: ["message"] }).messages), marks, why);
    store.close();
  }
});

test("the desktop app finds and marks the same without a connection", () => {
  const cache = new HistoryCache(":memory:");
  for (const [index, { text }] of CASES.entries()) cache.save(`c${index}`, 1, [{ seq: 1, id: "e1", kind: "user", text }], 1);
  for (const [index, { why, query, marks }] of CASES.entries()) {
    assert.deepEqual(marksOf(cache.searchLocal(query, { conversationIds: [`c${index}`] }).messages), marks, why);
  }
  cache.close();
});
