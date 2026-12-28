// What the iPhone's dictation is told to expect (src/dictation): at most 100 words, so which ones matters.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fitWords, keepMemoryWords, MAX_WORDS, memoryWords, rankedTerms, saidDone, termsIn } from "../src/dictation/words.ts";

test("terms are what a person may say, not the code and addresses around them", () => {
  assert.deepEqual(termsIn("把 composer 的改动合到 TestFlight，用 GPT-6 看一下 CI"), ["composer", "TestFlight", "GPT-6", "CI"]);
  assert.deepEqual(termsIn("看 src/dictation/words.ts 和 https://example.com/Path?q=Token，提交是 3f9ac21d，字段叫 user_name 和 conversationId"), []);
  assert.deepEqual(termsIn("```ts\nconst Server = Fastify();\n```\n改用 Fastify"), ["Fastify"]);
  // English prose: a capital inside a sentence is a name, one that begins it is not.
  assert.deepEqual(termsIn("Please ask Priya about the rollout. Tomorrow works. We ship on iOS."), ["Priya", "iOS"]);
});

test("a picture or a log pasted as one long run does not hold the server up", () => {
  const started = performance.now();
  assert.deepEqual(termsIn(`看这个 ${"QmFzZTY0aaaa".repeat(8000)} 用 Grafana`), ["Grafana"]);
  assert.ok(performance.now() - started < 2000);
});

test("what is said often, and by the person, comes first", () => {
  const said = [
    { text: "先看 Grafana", weight: 1 },
    { text: "Sentry 又报了", weight: 3 },
    { text: "grafana 和 Loki", weight: 1 },
  ];
  assert.deepEqual(rankedTerms(said), ["Sentry", "Grafana", "Loki"]);
});

test("a long list does not push out the others, and none takes more than there is room for", () => {
  const many = Array.from({ length: 300 }, (_, i) => `Task${i}`);
  const words = fitWords([
    { words: ["Gooko", "gooko"], atLeast: 25 },
    { words: many, atLeast: 30 },
    { words: ["李雷", "Priya"], atLeast: 20 },
  ]);
  assert.equal(words.length, MAX_WORDS);
  assert.deepEqual([words[0], words.includes("李雷"), words.includes("Priya"), words.includes("gooko")], ["Gooko", true, true, false]);
});

test("the words a tidy-up names are kept until one names others", () => {
  const kept = new Map<string, string>();
  const store = { kvGet: (key: string) => kept.get(key), kvSet: (key: string, value: string) => void kept.set(key, value) };
  const reply = `folded 2, left 0 (people.md)\n\nWords: 李雷、Priya, \`Gooko\`, ghp_${"a".repeat(36)}, src/main.ts, a phrase that is far too long to be said`;
  assert.equal(saidDone(reply), "folded 2, left 0 (people.md)");
  assert.equal(saidDone("**Words:** Gooko\nfolded 1"), "folded 1", "names never end up in the log of the home");
  keepMemoryWords(store, "a", reply);
  assert.deepEqual(memoryWords(store, "a"), ["李雷", "Priya", "Gooko"]);
  keepMemoryWords(store, "a", "folded 1");
  assert.deepEqual(memoryWords(store, "a"), ["李雷", "Priya", "Gooko"]);
  // As models write it now and then.
  for (const line of ["**Words**: 李雷, Vite", "Words：李雷、Vite"]) {
    keepMemoryWords(store, "a", `folded 1\n\n${line}`);
    assert.deepEqual(memoryWords(store, "a"), ["李雷", "Vite"]);
    assert.equal(saidDone(`${line}\nfolded 1`), "folded 1");
  }
  keepMemoryWords(store, "a", "folded 1\nWords: none");
  assert.deepEqual(memoryWords(store, "a"), []);
  assert.deepEqual(memoryWords(store, "b"), []);
});
