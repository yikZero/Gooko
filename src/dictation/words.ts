// What the iPhone's dictation is told to expect: names and terms that Apple's recognizer does not know, or takes for
// another word. It listens for at most 100 of them at once, so they are chosen anew each time someone starts to speak:
// what has a name in Gooko, what this conversation is about, what they put right before, what memory/ knows.
//
// Terms are picked out of text by their spelling, which finds the ones in Latin letters. A person's name in Chinese
// looks like any other words: those come from the memory tidy-up (src/memory/dream.ts), whose model reads memory/ anyway
// and ends with the words worth knowing.

import { COMMON_WORDS, cleanMessageForRecall } from "../memory/related.ts";
import { looksSecret } from "../shared/memory-notes.ts";
import type { ConversationRow, Store } from "../store.ts";
import { textOf } from "../store-format.ts";

/** Apple's limit: "the total number of phrases across all tags to no more than 100" (AnalysisContext.contextualStrings). */
export const MAX_WORDS = 100;
/** Apple again: a phrase is one or two words. A name of three still helps. */
const MAX_PARTS = 3;
const MAX_CHARS = 30;
/** How far back a conversation is read, in messages of each side. */
const RECENT_MESSAGES = 20;
const MAX_MEMORY_WORDS = 60;

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
/**
 * What is never said out loud, longest first: code, a run of anything without a space (a key, a picture as text: the
 * patterns after it would take minutes over one), addresses, paths, snake_case.
 */
const UNSPOKEN = [
  /```[\s\S]*?(?:```|$)/g,
  /[!-~]{100,}/g,
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s<>)\]]+/gi,
  /[\w.+-]+@[\w-]+\.[\w.-]+/g,
  /[\w.@~-]*(?:\/[\w.@~-]+)+\/?/g,
  /\w*_\w*/g,
];
const LATIN_WORD = /(?<![A-Za-z0-9])[A-Za-z][A-Za-z0-9]*(?:[-.+#][A-Za-z0-9]+)*/g;

/** Whether a word is spelled like a name: `GitHub`, `iOS`, `GPT-6`, `CI`; not like code (`conversationId`, `main.ts`, a hash). */
function spelledLikeName(word: string): boolean {
  if (/^[0-9a-f]{7,}$/i.test(word) && /\d/.test(word)) return false;
  if (/^[a-z]+[A-Z]/.test(word)) return word.length <= 8;
  if ((word.match(/[A-Z][a-z]+/g)?.length ?? 0) > 2) return false;
  return /^.+[A-Z]/.test(word) || /\d/.test(word);
}

/** The terms of one message, each once. */
export function termsIn(text: string): string[] {
  const spoken = UNSPOKEN.reduce((rest, pattern) => rest.replace(pattern, "\n"), text);
  // Between Chinese words any word in Latin letters is one the recognizer has to be ready for.
  const mixed = CJK.test(spoken);
  const found = new Set<string>();
  for (const match of spoken.matchAll(LATIN_WORD)) {
    const word = match[0];
    if (word.length < 2 || word.length > MAX_CHARS || COMMON_WORDS.has(word.toLowerCase())) continue;
    if (word.includes(".") && !/^[A-Z]/.test(word)) continue;
    const insideSentence = /[\p{L}\p{N},;][^\S\n]*$/u.test(spoken.slice(Math.max(0, match.index - 8), match.index));
    if (spelledLikeName(word) || (mixed && word.length > 2 && !/^[a-z]+[A-Z]/.test(word)) || (insideSentence && /^[A-Z][a-z]/.test(word))) found.add(word);
  }
  return [...found];
}

/** The terms of several texts: those that count most first, then those of the texts named first. */
export function rankedTerms(texts: readonly { readonly text: string; readonly weight?: number }[]): string[] {
  const seen = new Map<string, { readonly word: string; score: number }>();
  for (const { text, weight = 1 } of texts) {
    for (const word of termsIn(text)) {
      const entry = seen.get(word.toLowerCase());
      if (entry) entry.score += weight;
      else seen.set(word.toLowerCase(), { word, score: weight });
    }
  }
  return [...seen.values()].sort((a, b) => b.score - a.score).map((entry) => entry.word);
}

/** A name as it is said (`acme/app` by its last part), or the terms in one too long to be listened for as a whole. */
const phrasesOf = (name: string): string[] => {
  const plain = name
    .replace(/^\S*\//, "")
    .replace(/\p{Extended_Pictographic}|\u{fe0f}|\u{200d}/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  return speakable(plain) ? [plain] : termsIn(plain);
};

const speakable = (phrase: string) =>
  phrase.length >= 2 && phrase.length <= MAX_CHARS && phrase.split(" ").length <= MAX_PARTS && /\p{L}/u.test(phrase) && !/[/_\\]/.test(phrase);

/**
 * At most `max` words of all groups, each once: of every group its first `atLeast`, then more of them in the order the
 * groups are in while there is room.
 */
export function fitWords(groups: readonly { readonly words: readonly string[]; readonly atLeast: number }[], max = MAX_WORDS): string[] {
  const chosen = new Map<string, string>();
  const take = (words: readonly string[]) => {
    for (const word of words) if (chosen.size < max && !chosen.has(word.toLowerCase())) chosen.set(word.toLowerCase(), word);
  };
  for (const { words, atLeast } of groups) take(words.slice(0, atLeast));
  for (const { words, atLeast } of groups) take(words.slice(atLeast));
  return [...chosen.values()];
}

/** What was said last in a conversation, newest first on either side; what its person wrote counts more. */
function recentlySaid(store: Store, conversationId: string): { text: string; weight: number }[] {
  const said = (entry: unknown) => textOf((entry as { message?: { content?: unknown } })?.message?.content);
  const asked = store
    .latestUserMessages(conversationId, RECENT_MESSAGES)
    .filter((row) => row.origin !== "system")
    .reverse();
  const answered = store.assistantEntriesBefore(conversationId, Number.MAX_SAFE_INTEGER, RECENT_MESSAGES);
  return [
    ...asked.map((row) => ({ text: cleanMessageForRecall(said(row.entry)), weight: 3 })),
    ...answered.map((row) => ({ text: said(row.entry), weight: 1 })),
  ];
}

/** What a person may be about to say: `conversationId` is where they are. */
export function dictationWords(
  store: Store,
  userId: string,
  about: {
    readonly conversationId?: string;
    /** What they put right by hand, the newest first. */
    readonly corrected: readonly string[];
    /** What Gooko, its assistants and projects are called. */
    readonly names: readonly string[];
    readonly taskTitles: readonly string[];
  },
): string[] {
  const longTerm = store.listConversations().filter((row) => row.userId === userId && isLongTerm(row) && row.status !== "archived");
  // The assistant they are talking to first.
  const memories = longTerm.sort((a, b) => Number(b.id === about.conversationId) - Number(a.id === about.conversationId));
  return fitWords([
    { words: about.names.flatMap(phrasesOf), atLeast: 25 },
    { words: about.corrected.filter(speakable), atLeast: 15 },
    { words: about.conversationId ? rankedTerms(recentlySaid(store, about.conversationId)) : [], atLeast: 30 },
    { words: memories.flatMap((row) => memoryWords(store, row.id)), atLeast: 20 },
    { words: rankedTerms(about.taskTitles.map((text) => ({ text }))), atLeast: 10 },
  ]);
}

const isLongTerm = (row: ConversationRow) => row.kind === "main" || row.kind === "assistant";

/*
 * The words of memory/. A tidy-up is shown the ones it named last and names them anew on a line of its own, `Words: …`.
 */

const wordsKey = (conversationId: string) => `dictation:words:${conversationId}`;
/** Also as `**Words**: …` or with a full-width colon. */
const WORDS_LINE = /^[^\p{L}\p{N}\n]*Words[*_`]*[ \t]*[:：](.*)$/imu;

/** What a tidy-up is asked for, in its instructions. */
export const WORDS_RULE = `- After that line, one more, \`Words: …\`: the names in memory/ that speech recognition would get wrong, so that the person can dictate them: people, products, projects, teams, terms of their work, each spelled as they write it, separated by commas, at most ${MAX_MEMORY_WORDS}, the ones they are most likely to say first. No everyday words, nothing longer than two or three words, no paths or ids. Start from <spoken-words> when there is one: keep what memory/ still has, add what is new.`;

export function memoryWords(store: Pick<Store, "kvGet">, conversationId: string): string[] {
  try {
    const parsed: unknown = JSON.parse(store.kvGet(wordsKey(conversationId)) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((word): word is string => typeof word === "string") : [];
  } catch {
    return [];
  }
}

/** Keeps the words a tidy-up ended with; a reply without the line leaves the ones there are. */
export function keepMemoryWords(store: Pick<Store, "kvSet">, conversationId: string, reply: string | undefined): void {
  const line = WORDS_LINE.exec(reply ?? "")?.[1];
  if (line === undefined) return;
  const words = line
    .split(/[,，、;；]/)
    .map((word) => word.replace(/^[\s"'`“”‘’「」*()]+|[\s"'`“”‘’「」*().。]+$/g, ""))
    .filter((word) => speakable(word) && !looksSecret(word) && word.toLowerCase() !== "none");
  store.kvSet(wordsKey(conversationId), JSON.stringify([...new Set(words)].slice(0, MAX_MEMORY_WORDS)));
}

/** The first line of a tidy-up's reply that is not the words: what it says it did. */
export const saidDone = (reply: string | undefined): string | undefined =>
  reply
    ?.split("\n")
    .map((line) => line.trim())
    .find((line) => line && !WORDS_LINE.test(line));
