// How the entries table is cut into windows for the apps: a page around an anchor (`conversations.history.getAround`) and where a turn
// begins, so a snapshot or a history page never starts inside one (src/shared/turn-start.ts).
import type { StatementSync } from "node:sqlite";
import type { InputIntent } from "./protocol.ts";
import { escapeLike } from "./search.ts";
import { INTENT_POLICIES, isTriggerIntent } from "./shared/timeline-events.ts";
import { NOT_TURN_START_INTENTS } from "./shared/turn-start.ts";
import type { EntryRow } from "./store.ts";
import { asRows, ENTRY_SELECT, type EntrySql, toEntryRow } from "./store-format.ts";

type Prepare = (sql: string) => StatementSync;

const quoted = (values: readonly string[]) => values.map((value) => `'${value}'`).join(", ");
const TRIGGER_INTENTS = Object.keys(INTENT_POLICIES).filter((intent) => isTriggerIntent(intent as InputIntent));
// The host's side of `opensTurn`: an owner's message (not a reply to questions, not a greeting), or a trigger, stored
// as a user message (a prompt with a trigger intent) or as a shown custom message (a job or a PR follow-up waking it), or
// the results of runs handed back.
const TURN_STARTS_SQL = `SELECT seq, timestamp_ms FROM entries WHERE conversation_id = ? AND seq BETWEEN ? AND ? AND (
  (entry_type = 'message' AND role = 'user' AND COALESCE(intent, 'chat') NOT IN (${quoted(NOT_TURN_START_INTENTS)}))
  OR (entry_type = 'custom_message' AND intent IN (${quoted(TRIGGER_INTENTS)}) AND json_extract(entry, '$.display') = 1)
  OR (entry_type = 'custom_message' AND intent = 'notes_wake' AND json_array_length(entry, '$.details.cards') > 0 AND json_extract(entry, '$.display') = 1)
)`;
const TURN_START_SQL = `${TURN_STARTS_SQL} ORDER BY seq DESC LIMIT 1`;
const NEXT_TURN_START_SQL = `${TURN_STARTS_SQL} ORDER BY seq LIMIT 1`;

/** The newest seq from `fromSeq` to `toSeq` (both included) whose message begins a turn. */
export function turnStartBetween(prepare: Prepare, conversationId: string, fromSeq: number, toSeq: number): number | undefined {
  return (prepare(TURN_START_SQL).get(conversationId, fromSeq, toSeq) as { seq: number } | undefined)?.seq;
}

/**
 * Where a window from `first` to `last` has to begin and end to hold its turns whole: at most `reach` entries away from
 * its other end, and as far as it is where a turn is longer. Its end is then at least past the results of the calls
 * that are in it, which would seem to have none.
 */
function wholeTurns(
  prepare: Prepare,
  conversationId: string,
  first: number,
  last: number,
  reach: number,
): { readonly from: number; readonly to: number; readonly end: number } {
  const from = turnStartBetween(prepare, conversationId, Math.max(1, last - reach + 1), first) ?? first;
  const { end } = prepare("SELECT MAX(seq) AS end FROM entries WHERE conversation_id = ?").get(conversationId) as { end: number };
  const next = prepare(NEXT_TURN_START_SQL).get(conversationId, last + 1, first + reach) as { seq: number } | undefined;
  if (next) return { from, to: next.seq - 1, end };
  if (end < first + reach) return { from, to: end, end };
  const other = prepare(
    "SELECT seq FROM entries WHERE conversation_id = ? AND seq > ? AND entry_type = 'message' AND role IN ('user', 'assistant') ORDER BY seq LIMIT 1",
  ).get(conversationId, last) as { seq: number } | undefined;
  return { from, to: other ? other.seq - 1 : end, end };
}

/**
 * Context window centered around `anchorSeq` (`0` = latest tail), oldest first, with flags for whether older/newer
 * entries exist. `reach`: with the turns it cuts into whole, when they are no longer than that.
 */
export function entriesAround(
  prepare: Prepare,
  conversationId: string,
  anchorSeq: number,
  before: number,
  after: number,
  reach?: number,
): { readonly entries: EntryRow[]; readonly hasOlder: boolean; readonly hasNewer: boolean } {
  const safeBefore = Number.isFinite(before) ? Math.max(0, Math.min(80, Math.floor(before))) : 25;
  const safeAfter = Number.isFinite(after) ? Math.max(0, Math.min(80, Math.floor(after))) : 25;
  const effectiveAnchor = anchorSeq > 0 ? anchorSeq : Number.MAX_SAFE_INTEGER;
  const olderRows = asRows<EntrySql>(
    prepare(`${ENTRY_SELECT} WHERE conversation_id = ? AND seq <= ? ORDER BY seq DESC LIMIT ?`).all(conversationId, effectiveAnchor, safeBefore + 2),
  );
  const hasOlder = olderRows.length > safeBefore + 1;
  const keptOlder = (hasOlder ? olderRows.slice(0, safeBefore + 1) : olderRows).reverse();

  const newerRows =
    anchorSeq > 0
      ? asRows<EntrySql>(
          prepare(`${ENTRY_SELECT} WHERE conversation_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?`).all(conversationId, anchorSeq, safeAfter + 1),
        )
      : [];
  const hasNewer = newerRows.length > safeAfter;
  const keptNewer = hasNewer ? newerRows.slice(0, safeAfter) : newerRows;
  const rows = [...keptOlder, ...keptNewer];
  const [first, last] = [rows[0]?.seq, rows.at(-1)?.seq];
  if (reach === undefined || first === undefined || last === undefined) return { entries: rows.map(toEntryRow), hasOlder, hasNewer };
  const { from, to, end } = wholeTurns(prepare, conversationId, first, last, reach);
  const more = (start: number, end: number) =>
    start > end
      ? []
      : asRows<EntrySql>(prepare(`${ENTRY_SELECT} WHERE conversation_id = ? AND seq >= ? AND seq <= ? ORDER BY seq`).all(conversationId, start, end));
  const entries = [...(hasOlder ? more(from, first - 1) : []), ...rows, ...(hasNewer ? more(last + 1, to) : [])];
  return { entries: entries.map(toEntryRow), hasOlder: hasOlder && entries[0]!.seq > 1, hasNewer: hasNewer && to < end };
}

/** How many steps a search reads at most: what it looks for may also be only in what is stored beside their text. */
const STEPS_READ = 1500;

/**
 * The tool calls and results whose stored text has all of `words` (lower case), newest first, and some where it is not
 * in what they say. Read from the entries themselves, as the search index has only the beginnings of calls and no
 * result: 60 MB of them take about 70 ms. SQLite's LIKE knows no case but of ASCII letters, so a word with others
 * (`Привет`) is left to who reads the text.
 */
export function* stepsWith(prepare: Prepare, conversationId: string, words: readonly string[], sinceMs = 0): Generator<EntryRow> {
  const likes = words
    .filter((word) => /^[\0-\x7f]*$/.test(word) || word === word.toUpperCase())
    .map((word) => `%${escapeLike(JSON.stringify(word).slice(1, -1))}%`);
  const rows = prepare(
    `${ENTRY_SELECT} WHERE conversation_id = ? AND entry_type = 'message' AND role IN ('assistant', 'toolResult') AND COALESCE(timestamp_ms, 0) >= ?
     ${"AND entry LIKE ? ESCAPE '\\' ".repeat(likes.length)}ORDER BY seq DESC LIMIT ${STEPS_READ}`,
  ).iterate(conversationId, sinceMs, ...likes) as Iterable<EntrySql>;
  for (const row of rows) yield toEntryRow(row);
}

// A message with words of its own, or a reply that was stopped or failed: not one that only calls tools, nor a result.
const BLANKS_SQL = "char(9, 10, 13, 32)";
const HAS_WORDS_SQL = `entry_type = 'message' AND (role = 'user' OR (role = 'assistant' AND (
  json_extract(entry, '$.message.stopReason') IN ('aborted', 'error')
  OR EXISTS (SELECT 1 FROM json_each(entry, '$.message.content') AS block WHERE CASE block.type
    WHEN 'text' THEN trim(block.value, ${BLANKS_SQL}) <> ''
    WHEN 'object' THEN json_extract(block.value, '$.type') = 'text' AND trim(json_extract(block.value, '$.text'), ${BLANKS_SQL}) <> ''
    ELSE 0 END)
)))`;

// Of those, what a reader follows a conversation by: not what the model said on its way to its next tool call.
const IS_TALK_SQL = `${HAS_WORDS_SQL} AND (role = 'user' OR NOT EXISTS (
  SELECT 1 FROM json_each(entry, '$.message.content') AS block WHERE CASE block.type WHEN 'object' THEN json_extract(block.value, '$.type') = 'toolCall' ELSE 0 END
))`;

/**
 * What was said up to `anchorSeq` (`before` messages and the one at or before it) and after it (`after`): a person's
 * messages and the replies that end a turn, each with everything stored between it and the next one, oldest first. So a
 * page ends where the next one begins, or with the conversation (no `hasNewer`).
 */
export function talkAround(
  prepare: Prepare,
  conversationId: string,
  anchorSeq: number,
  before: number,
  after: number,
): { readonly entries: EntryRow[]; readonly hasNewer: boolean } {
  const seqs = (where: string, limit: number) =>
    (
      prepare(`SELECT seq FROM entries WHERE conversation_id = ? AND ${IS_TALK_SQL} AND ${where} LIMIT ?`).all(conversationId, anchorSeq, limit) as {
        seq: number;
      }[]
    ).map((row) => row.seq);
  // One more each way: whether there is an older one, and where the last one's steps end.
  const older = seqs("seq <= ? ORDER BY seq DESC", before + 2);
  const newer = seqs("seq > ? ORDER BY seq", after + 1);
  const from = older.length > before + 1 ? older[before]! : 0;
  const hasNewer = newer.length > after;
  const to = hasNewer ? newer[after]! : Number.MAX_SAFE_INTEGER;
  const rows = asRows<EntrySql>(prepare(`${ENTRY_SELECT} WHERE conversation_id = ? AND seq >= ? AND seq < ? ORDER BY seq`).all(conversationId, from, to));
  return { entries: rows.map(toEntryRow), hasNewer };
}

/**
 * How many messages lie before `fromSeq` and after `toSeq`, and when the newest was stored (ms): a person's, the
 * model's and the tools' results, or with `wordsOnly` those with words of their own.
 */
export function messagesOutside(
  prepare: Prepare,
  conversationId: string,
  fromSeq: number,
  toSeq: number,
  wordsOnly = false,
): { readonly older: number; readonly newer: number; readonly newestAt: number | null } {
  const counted = wordsOnly ? HAS_WORDS_SQL : "entry_type = 'message' AND role IN ('user', 'assistant', 'toolResult')";
  return prepare(
    `SELECT COUNT(CASE WHEN seq < ? THEN 1 END) AS older, COUNT(CASE WHEN seq > ? THEN 1 END) AS newer, MAX(timestamp_ms) AS newestAt
     FROM entries WHERE conversation_id = ? AND ${counted}`,
  ).get(fromSeq, toSeq, conversationId) as { older: number; newer: number; newestAt: number | null };
}
