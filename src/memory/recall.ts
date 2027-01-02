// What a conversation can look up of its past word for word (recall_history / read_history; a task only its own), and
// which long-term ones, left alone, are big enough to compact before their person comes back (`/gooko-tidy`, docs/memory.md).

import { join } from "node:path";
import { clientError } from "../client-errors.ts";
import { projectUserText } from "../files/user-entry.ts";
import type { GookoDialogContext } from "../gooko/dialog.ts";
import { parseCommandKeyMarker } from "../gooko/input-format.ts";
import type { GookoHome } from "../home.ts";
import { log } from "../log.ts";
import { settingsFor } from "../settings.ts";
import { cut, cutLine, isFailedToolResultEntry, safeSlice, safeTail } from "../shared/message-format.ts";
import { buildSnippet, matchesAllTerms, parseSearchQuery } from "../shared/search-match.ts";
import { summarizeToolCall } from "../shared/tool-step.ts";
import type { ConversationRow, EntryRow, Store } from "../store.ts";
import { cleanMessageForRecall, formatAutoRecall } from "./related.ts";
import type { MemoryScope } from "./search-index.ts";

/** A conversation left alone this long is compacted when big (its one-hour prompt cache has run out by then). */
export const TIDY_AFTER_MS = 60 * 60_000;
/** The least size worth asking about; the bridge decides by the model's window (extensions/long-term-memory.ts thresholds). */
export const TIDY_FLOOR_TOKENS = 100_000;

interface UsageLike {
  readonly totalTokens?: number;
  readonly input?: number;
  readonly output?: number;
  readonly cacheRead?: number;
  readonly cacheWrite?: number;
}
interface EntryLike {
  readonly type?: string;
  readonly timestamp?: string;
  readonly display?: boolean;
  readonly content?: unknown;
  readonly usage?: UsageLike;
  readonly message?: {
    readonly role?: string;
    readonly content?: unknown;
    readonly usage?: UsageLike;
    readonly toolName?: string;
    readonly toolCallId?: string;
    readonly isError?: boolean;
    readonly stopReason?: string;
    readonly errorMessage?: string;
  };
}

const tokensOf = (u: UsageLike | undefined) => (u ? u.totalTokens || (u.input ?? 0) + (u.output ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0) : 0);

/** Tokens in the context after the latest model call, as Pi counts them; undefined right after a compaction. */
export function contextTokens(entries: readonly { readonly entry: unknown }[]): number | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]!.entry as EntryLike;
    if (e?.type === "compaction") return undefined;
    const tokens = e?.type === "usage" ? tokensOf(e.usage) : e?.message?.role === "assistant" ? tokensOf(e.message.usage) : 0;
    if (tokens > 0) return tokens;
  }
  return undefined;
}

/** A person's Gooko and assistants that were left alone long enough and are big enough to compact now. */
export function tidyDue(store: Store, isRunning: (id: string) => boolean, now = Date.now()): string[] {
  return store
    .listConversations()
    .filter(
      (row) =>
        (row.kind === "main" || row.kind === "assistant") &&
        row.status !== "archived" &&
        !isRunning(row.id) &&
        typeof row.lastActivityAt === "number" &&
        now - row.lastActivityAt >= TIDY_AFTER_MS &&
        (contextTokens(store.entries(row.id, 40)) ?? 0) >= TIDY_FLOOR_TOKENS,
    )
    .map((row) => row.id);
}

/** A tool call as `[bash: git status]`: a script's own words, else what the call was about. */
function callText(name: string, args: unknown): string {
  const { command, code } = (args ?? {}) as { readonly command?: unknown; readonly code?: unknown };
  const script = [command, code].find((value) => typeof value === "string");
  const about = typeof script === "string" ? cutLine(script, 200) : summarizeToolCall(name, args);
  return about ? `[${name}: ${about}]` : `[${name}]`;
}

/** The text of a message; the calls among it as `[tool: about]`, unless they are told apart from it. */
const textOf = (content: unknown, withCalls = true): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content
          .map((block: { type?: string; text?: string; name?: string; arguments?: unknown }) =>
            block?.type === "text" ? (block.text ?? "") : withCalls && block?.type === "toolCall" ? callText(block.name ?? "tool", block.arguments) : "",
          )
          .filter(Boolean)
          .join("\n")
      : "";

/** What a tool answered, cut. A failure often says why at its end (a command's last lines), so that stays too. */
function resultText(text: string, failed: boolean): string {
  return failed && text.length > 600 ? `${cut(text, 200)}\n${safeTail(text, 400)}` : cut(text, 600);
}

/**
 * Who wrote a message, as the conversation that looks it up (`reader`) would say it: `you`, the `person`, a `task`, or
 * another assistant by name. What an assistant sent to a task is not the person's word.
 */
function speaker(store: Store, reader: string, where: ConversationRow, role: "user" | "assistant", origin?: EntryRow["origin"]): string {
  if (role === "user" && origin === "system") return "Gooko";
  if (role === "user" && !origin?.startsWith("assistant:")) return "person";
  const id = role === "user" ? origin!.slice("assistant:".length) : where.id;
  if (id === reader) return "you";
  const row = store.conversation(id);
  return row?.kind === "session" ? "task" : (row?.title ?? "assistant");
}

/** Total character budget returned by one `read_history` call so a single span cannot flood context. */
export const MAX_READ_HISTORY_CHARS = 24_000;

/** Formats a timestamp in local time (`YYYY-MM-DD HH:MM`) so recalled history matches the host Mac's clock. */
export function formatLocalTimestamp(input: string | number | undefined): string {
  if (input === undefined) return "";
  const date = new Date(input);
  if (Number.isNaN(date.getTime())) return typeof input === "string" ? input.slice(0, 16).replace("T", " ") : "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * Coordinates periodic `/gooko-tidy` sweeps: skips conversations already tidied at their latest activity timestamp,
 * avoids overlapping runs for the same conversation, and only commits completion after `runTidy` ran and succeeded
 * (false: skipped, e.g. while Gooko restarts, so a later sweep tries again).
 */
export function createTidyRunner(
  store: Store,
  isRunning: (id: string) => boolean,
  runTidy: (id: string) => Promise<boolean>,
  onError: (id: string, error: unknown) => void = (id, error) => log.error("memory", "tidying up failed", { conversation: id, error }),
) {
  const tidied = new Map<string, number>();
  const inFlight = new Set<string>();
  return (now = Date.now()): Promise<void>[] => {
    const started: Promise<void>[] = [];
    for (const id of tidyDue(store, isRunning, now)) {
      const at = store.conversation(id)?.lastActivityAt ?? 0;
      if (tidied.get(id) === at || inFlight.has(id)) continue;
      inFlight.add(id);
      const job = runTidy(id)
        .then((ran) => {
          if (ran) tidied.set(id, at);
        })
        .catch((error) => onError(id, error))
        .finally(() => {
          inFlight.delete(id);
        });
      started.push(job);
    }
    return started;
  };
}

/** Where the steps are folded, what is said between two of them, and Gooko's own notices, are cut to this. */
const ASIDE_CHARS = 300;

/** A tool call with everything it was given, a text (a script, a file's content) as it is. */
function wholeCall({ name, args }: ToolCall): string {
  const fields = Object.entries((args ?? {}) as Record<string, unknown>);
  return [`[${name}]`, ...fields.map(([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`)].join("\n");
}

/** A step (a tool call or its result) with nothing left out; undefined for an entry that is neither. */
function wholeStep(entry: EntryRow, counts: (call: ToolCall) => boolean = () => true): string | undefined {
  const m = (entry.entry as EntryLike).message;
  if (m?.role === "toolResult") return textOf(m.content);
  return callsOf(entry).filter(counts).map(wholeCall).join("\n") || undefined;
}

const resultName = (m: NonNullable<EntryLike["message"]>) => `${m.toolName ?? "tool"} ${isFailedToolResultEntry({ message: m }) ? "FAILED" : "result"}`;

/**
 * One stored entry as a line of plain text, or undefined for what is not part of the conversation. `folded`: without
 * the calls a message makes, which its reader sees in another line (`stepsLine`). `whole`: nothing of it is cut.
 */
function entryLine(
  entry: EntryRow,
  who: (role: "user" | "assistant") => string,
  commandMessage?: string,
  as: "folded" | "steps" | "whole" = "steps",
): string | undefined {
  const folded = as === "folded";
  const short = (text: string, max: number) => (as === "whole" ? text : cut(text, max));
  const e = entry.entry as EntryLike;
  const formatted = formatLocalTimestamp(e?.timestamp);
  const at = `#${entry.seq} ${formatted ? `${formatted} ` : ""}`;
  if (e?.type === "compaction") return `${at}(compacted here)`;
  if (e?.type === "custom_message" && e.display) return `${at}note: ${short(textOf(e.content), folded ? ASIDE_CHARS : 1500)}`;
  const m = e?.type === "message" ? e.message : undefined;
  if (!m) return undefined;
  if (m.role === "user") {
    const clean = projectUserText(textOf(m.content), commandMessage, { stripCommandKey: Boolean(entry.commandKey) });
    return `${at}${who("user")}: ${short(clean, folded && entry.origin === "system" ? ASIDE_CHARS : 4000)}`;
  }
  if (m.role === "assistant") {
    // A reply that was stopped or whose request failed often has no words at all.
    const ended = m.stopReason === "aborted" ? "(stopped)" : m.stopReason === "error" ? `(FAILED: ${cutLine(m.errorMessage ?? "error", 300)})` : "";
    const words = as === "whole" ? [textOf(m.content, false), wholeStep(entry)].filter(Boolean).join("\n") : textOf(m.content, !folded);
    const text = [short(folded ? words.trim() : words, folded && callsOf(entry).length > 0 ? ASIDE_CHARS : 4000), ended].filter(Boolean).join("\n");
    return text ? `${at}${who("assistant")}: ${text}` : undefined;
  }
  if (m.role === "toolResult") {
    const text = textOf(m.content);
    return `${at}${resultName(m)}: ${as === "whole" ? text : resultText(text, isFailedToolResultEntry({ message: m }))}`;
  }
  return undefined;
}

/** A line of what is read, and the entries it stands for. */
interface ReadLine {
  readonly seq: number;
  readonly to: number;
  readonly line: string;
}

/** A failure as one line: how the output begins, and its end, where a command says why. */
function whyFailed(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 300 ? `${cut(line, 100)} ${safeTail(line, 200)}` : line;
}

interface ToolCall {
  readonly id?: string;
  readonly name: string;
  readonly args: unknown;
}
const callsOf = ({ entry }: EntryRow): ToolCall[] => {
  const content = (entry as EntryLike).message?.content;
  if ((entry as EntryLike).message?.role !== "assistant" || !Array.isArray(content)) return [];
  return content.flatMap((block: { type?: string; id?: string; name?: string; arguments?: unknown }) =>
    block?.type === "toolCall" ? [{ id: block.id, name: block.name ?? "tool", args: block.arguments }] : [],
  );
};

/** How many failures of one run of steps are told with their reason: the newest; of the others, the position. */
const FAILURES_TOLD = 3;

/**
 * The tool calls between two messages as one line: how often each tool ran, and which failed. `byId`: every call read,
 * as a message can come between a call and its result. `atEnd`: nothing came after these yet.
 */
function stepsLine(steps: readonly EntryRow[], byId: ReadonlyMap<string | undefined, ToolCall>, atEnd: boolean): ReadLine | undefined {
  const messageOf = (step: EntryRow) => (step.entry as EntryLike).message;
  const calls = steps.flatMap(callsOf);
  const results = steps.filter((step) => messageOf(step)?.role === "toolResult");
  const ran = steps.filter((step) => messageOf(step)?.role === "toolResult" || callsOf(step).length > 0);
  const [first, last] = [ran[0], ran.at(-1)];
  if (!first || !last) return undefined;
  const counts = new Map<string, number>();
  for (const name of calls.length > 0 ? calls.map((call) => call.name) : results.map((step) => messageOf(step)?.toolName ?? "tool"))
    counts.set(name, (counts.get(name) ?? 0) + 1);
  const failed = results.filter((step) => isFailedToolResultEntry(step.entry as EntryLike));
  const told = failed.slice(-FAILURES_TOLD).map((step) => {
    const m = messageOf(step)!;
    return `  #${step.seq} FAILED ${callText(m.toolName ?? "tool", byId.get(m.toolCallId)?.args)} ${whyFailed(textOf(m.content))}`;
  });
  const untold = failed.slice(0, -FAILURES_TOLD).map((step) => `#${step.seq}`);
  const latest = atEnd ? calls.at(-1) : undefined;
  const answered = results.some((step) => messageOf(step)?.toolCallId === latest?.id);
  return {
    seq: first.seq,
    to: last.seq,
    line: [
      `#${first.seq}-${last.seq} ${formatLocalTimestamp((last.entry as EntryLike).timestamp)} steps: ${[...counts].map(([name, n]) => `${name} ${n}`).join(", ")}`,
      ...(untold.length > 0 ? [`  FAILED too: ${untold.join(" ")}`] : []),
      ...told,
      ...(latest ? [`  latest: ${callText(latest.name, latest.args)}${answered ? "" : " (no result yet)"}`] : []),
    ].join("\n"),
  };
}

/** Entries as lines, each run of tool calls between two messages folded into one (`stepsLine`). */
function foldedLines(entries: readonly EntryRow[], lineOf: (entry: EntryRow) => string | undefined, atEnd: boolean): ReadLine[] {
  const byId = new Map(entries.flatMap(callsOf).map((call) => [call.id, call]));
  const lines: ReadLine[] = [];
  let steps: EntryRow[] = [];
  const fold = (isLast: boolean) => {
    const line = stepsLine(steps, byId, isLast);
    if (line) lines.push(line);
    steps = [];
  };
  for (const entry of entries) {
    const line = (entry.entry as EntryLike).message?.role === "toolResult" ? undefined : lineOf(entry);
    if (line) {
      fold(false);
      lines.push({ seq: entry.seq, to: entry.seq, line });
    }
    steps.push(entry);
  }
  fold(atEnd);
  return lines;
}

/** Whose memory a recall looks in: this conversation's home, or with `everywhere` all of its person's Gooko and assistants. */
function memoryScopes(store: Store, anchor: ConversationRow, everywhere: boolean): MemoryScope[] {
  const own = anchor.kind === "main" || anchor.kind === "assistant" ? [{ conversationId: anchor.id, home: anchor.cwd }] : [];
  if (!everywhere) return own;
  const others = store
    .listConversations()
    .filter((c) => c.id !== anchor.id && c.userId === anchor.userId && (c.kind === "main" || c.kind === "assistant") && c.status !== "archived")
    .map((c) => ({ conversationId: c.id, home: c.cwd }));
  return [...own, ...others];
}

function searchOf(input: { readonly query?: unknown; readonly since?: unknown }): { readonly query: string; readonly sinceMs?: number } {
  const query = typeof input.query === "string" ? input.query.trim() : "";
  if (!query) throw new Error("query is required");
  const sinceMs = typeof input.since === "string" && input.since.trim() ? Date.parse(input.since) : undefined;
  if (Number.isNaN(sinceMs)) throw new Error("since is a time: ISO-8601 with its offset");
  return { query, ...(sinceMs === undefined ? {} : { sinceMs }) };
}

export function recallHistory(store: Store, row: ConversationRow, input: { query?: unknown; everywhere?: unknown; project?: unknown; since?: unknown }) {
  const { query, sinceMs } = searchOf(input);
  const project = typeof input.project === "string" ? input.project.trim() : "";
  const anchor = row;
  const everywhere = input.everywhere === true;
  const scopes = memoryScopes(store, anchor, everywhere);
  const homes = new Map(scopes.map((s) => [s.conversationId, s.home]));
  const memories = store.memory.search(query, scopes).map((hit) => ({
    ...(hit.conversationId === anchor.id ? {} : { conversation: hit.conversationId, title: store.conversation(hit.conversationId)?.title }),
    // Another home's file by its full path: this one's are relative to the working directory.
    path: hit.conversationId === anchor.id ? hit.path : join(homes.get(hit.conversationId) ?? "", hit.path),
    lines: hit.lines,
    ...(hit.heading ? { heading: hit.heading } : {}),
    ...(hit.history ? { superseded: true } : {}),
    ...(hit.partial ? { partial: true } : {}),
    text: hit.snippet,
  }));
  const found = store.search({
    query,
    userId: anchor.userId,
    includeArchived: true,
    limit: 12,
    ...(project ? { project } : {}),
    ...(sinceMs === undefined ? {} : { sinceMs }),
    // A project's messages are in its tasks, never in this conversation.
    ...(everywhere || project ? { scope: "all" as const } : { scope: "conversation" as const, conversationId: anchor.id }),
  });
  const saidBy = (id: string, seq: number, role: "user" | "assistant") =>
    speaker(store, anchor.id, store.conversation(id)!, role, role === "user" ? store.entriesAround(id, seq, 0, 0).entries[0]?.origin : undefined);
  return {
    memories,
    matches: found.messages.map((hit) => ({
      ...(hit.conversationId === anchor.id ? {} : { conversation: hit.conversationId, title: hit.conversationTitle }),
      seq: hit.seq,
      when: formatLocalTimestamp(hit.timestampMs),
      from: hit.role === "user" || hit.role === "assistant" ? saidBy(hit.conversationId, hit.seq, hit.role) : hit.role,
      text: hit.snippet,
    })),
  };
}

export function readHistory(
  store: Store,
  row: ConversationRow,
  input: { seq?: unknown; conversation?: unknown; before?: unknown; after?: unknown; steps?: unknown },
  maxChars = MAX_READ_HISTORY_CHARS,
) {
  const id = typeof input.conversation === "string" && input.conversation.trim() ? input.conversation.trim() : row.id;
  // Someone else's conversation is not there for this one.
  const where = store.conversation(id);
  if (where?.userId !== row.userId)
    throw clientError(`No such conversation: ${id}`, `没有这个对话：${id}`, "not_found", "recall_history finds messages with their conversation and seq.");
  const latest = input.seq === undefined;
  const seq = latest ? Number.MAX_SAFE_INTEGER : Number(input.seq);
  if (!Number.isFinite(seq)) throw new Error("seq is a number: recall_history finds messages with theirs");
  const span = (raw: unknown, unsaid = 6) => Math.max(0, Math.min(30, Number.isFinite(Number(raw)) ? Math.floor(Number(raw)) : unsaid));
  const [before, after] = [span(input.before, latest ? 10 : 6), span(input.after)];
  // Folded, `before` and `after` count what was said, however many steps lie between.
  const folded = input.steps !== true;
  const { entries, hasNewer } = folded ? store.talkAround(id, seq, before, after) : store.entriesAround(id, seq, before, after);
  const cmdMeta = store.commandMetaBatch(entries.flatMap((e) => e.commandKey ?? []));
  const lineOf = (e: EntryRow) => {
    const cmdMessage = e.commandKey ? cmdMeta.get(e.commandKey)?.commandMessage : undefined;
    return entryLine(e, (role) => speaker(store, row.id, where, role, e.origin), cmdMessage, folded ? "folded" : "steps");
  };
  const rendered = folded
    ? foldedLines(entries, lineOf, !hasNewer)
    : entries.flatMap((e): ReadLine[] => {
        const line = lineOf(e);
        return line ? [{ seq: e.seq, to: e.seq, line }] : [];
      });
  if (rendered.length === 0) return { conversation: id, messages: [] };
  // Anchor on the requested `seq` (or closest entry) and expand outward within the char budget so the match is never dropped.
  let anchor = rendered.findIndex((item) => item.to >= seq);
  if (anchor < 0) anchor = rendered.length - 1;
  let start = anchor;
  let end = anchor;
  let used = rendered[anchor]!.line.length;
  let left = anchor - 1;
  let right = anchor + 1;
  let takeLeft = true;
  while (left >= 0 || right < rendered.length) {
    const canLeft = left >= 0 && used + 1 + rendered[left]!.line.length <= maxChars;
    const canRight = right < rendered.length && used + 1 + rendered[right]!.line.length <= maxChars;
    if (!canLeft && !canRight) break;
    if ((takeLeft && canLeft) || !canRight) {
      used += 1 + rendered[left]!.line.length;
      start = left;
      left -= 1;
      takeLeft = false;
    } else {
      used += 1 + rendered[right]!.line.length;
      end = right;
      right += 1;
      takeLeft = true;
    }
  }
  // What was read and has nothing to show is not left out.
  // (A message left out may share its position with the steps it began, which are not.)
  const from = start === 0 ? entries[0]!.seq : Math.max(rendered[start]!.seq, rendered[start - 1]!.to + 1);
  const to = end === rendered.length - 1 ? entries.at(-1)!.seq : rendered[end]!.to;
  const outside = store.messagesOutside(id, from, to, folded);
  // Lines the budget clipped are left out also when they are only steps, which `outside` does not count.
  const older = outside.older || start;
  const newer = outside.newer || rendered.length - 1 - end;
  const newestAt = outside.newer > 0 ? (outside.newestAt ?? undefined) : (entries.at(-1)!.entry as EntryLike).timestamp;
  return {
    conversation: id,
    messages: rendered.slice(start, end + 1).map((item) => item.line),
    ...(older > 0 ? { older } : {}),
    ...(newer > 0 ? { newer, newest: formatLocalTimestamp(newestAt) } : {}),
  };
}

/** How many of a person's messages, of the task's own, of the notes it was shown and of its steps one search of a task gives. */
const OWN_MATCHES = 6;
const STEP_SNIPPET_CHARS = 300;
/** What looks things up is not what was looked for. */
const LOOKS_UP = new Set(["recall_history", "read_history"]);

/** What a step says, without a look into the history: the call, what it gave, or a script that makes one. */
function stepText(entry: EntryRow): string | undefined {
  if (LOOKS_UP.has((entry.entry as EntryLike).message?.toolName ?? "")) return undefined;
  const looks = ({ name, args }: ToolCall) => LOOKS_UP.has(name) || (name === "codemode" && /\b(recall|read)_history\b/.test(JSON.stringify(args)));
  return wholeStep(entry, (call) => !looks(call));
}

/**
 * A task's search of its own conversation and nothing else, from its first message on: what was said, and the commands
 * and results between, which the search index has only the beginnings of. A task has no memory/, so there is none in it.
 */
export function recallOwnHistory(store: Store, row: ConversationRow, input: { query?: unknown; since?: unknown }) {
  const { query, sinceMs } = searchOf(input);
  const said = (["user", "assistant", "notice"] as const).map((role) =>
    store.search({
      query,
      userId: row.userId,
      scope: "conversation",
      conversationId: row.id,
      role,
      kinds: ["message"],
      limit: OWN_MATCHES,
      ...(sinceMs === undefined ? {} : { sinceMs }),
    }),
  );
  const matches = said.flatMap(({ messages }) =>
    messages.map((hit) => ({
      seq: hit.seq,
      when: formatLocalTimestamp(hit.timestampMs),
      from:
        hit.role === "user"
          ? speaker(store, row.id, row, "user", store.entriesAround(row.id, hit.seq, 0, 0).entries[0]?.origin)
          : hit.role === "notice"
            ? "note"
            : "you",
      text: hit.snippet,
    })),
  );
  const { terms } = parseSearchQuery(query);
  let steps = 0;
  for (const entry of store.stepsWith(row.id, terms, sinceMs)) {
    const text = stepText(entry);
    if (!text || !matchesAllTerms(text.toLowerCase(), terms)) continue;
    steps += 1;
    if (steps > OWN_MATCHES) break;
    const e = entry.entry as EntryLike;
    matches.push({
      seq: entry.seq,
      when: formatLocalTimestamp(e.timestamp),
      from: e.message?.role === "toolResult" ? resultName(e.message) : "your call",
      text: buildSnippet(text, terms, STEP_SNIPPET_CHARS).snippet,
    });
  }
  const more = steps > OWN_MATCHES || said.some(({ totalMessages }) => (totalMessages ?? 0) > OWN_MATCHES);
  return { matches, ...(more ? { note: "Older ones match too: add a word to narrow it down." } : {}) };
}

/** A task's reading of its own conversation: as `readHistory`, or with `offset` the one entry at `seq`, uncut. */
export function readOwnHistory(
  store: Store,
  row: ConversationRow,
  input: { seq?: unknown; before?: unknown; after?: unknown; steps?: unknown; offset?: unknown },
  maxChars = MAX_READ_HISTORY_CHARS,
) {
  const { seq, before, after, steps } = input;
  if (input.offset === undefined) return readHistory(store, row, { seq, before, after, steps }, maxChars);
  const at = Number(seq);
  const entry = Number.isInteger(at) && at > 0 ? store.entriesAround(row.id, at, 0, 0).entries.find((one) => one.seq === at) : undefined;
  const command = entry?.commandKey ? store.commandMetaBatch([entry.commandKey]).get(entry.commandKey)?.commandMessage : undefined;
  const text = entry && entryLine(entry, (role) => speaker(store, row.id, row, role, entry.origin), command, "whole");
  if (!text) throw new Error("offset reads the one message or step at `seq`: recall_history finds them with theirs");
  // Not from the middle of an emoji: what was left out of a page would be said to come next, again and again.
  const from = text.length - safeSlice(text, Math.floor(Number(input.offset)) || 0).length;
  const part = safeSlice(text, from, from + maxChars);
  const next = from + part.length;
  return { messages: [part], ...(next < text.length ? { next_offset: next, length: text.length } : {}) };
}

/** Automatic per-turn recall from the conversation's own memory/ (main & assistants only). */
export function autoRecall(
  home: Pick<GookoHome, "root" | "piDir">,
  store: Store,
  row: ConversationRow,
  input: { text?: unknown; exclude?: unknown },
): { readonly text?: string; readonly keys: string[] } {
  if (row.kind !== "main" && row.kind !== "assistant") return { keys: [] };
  if (!settingsFor(home, row.userId).memoryRecall.enabled || store.accounts.user(row.userId)?.status !== "active") return { keys: [] };
  const text = typeof input.text === "string" ? input.text : "";
  if (!text.trim()) return { keys: [] };
  const cmdKey = parseCommandKeyMarker(text);
  const cmdMessage = cmdKey ? store.commandMessageForConversation(row.id, cmdKey) : undefined;
  const cleanText = cleanMessageForRecall(text, cmdMessage);
  if (!cleanText) return { keys: [] };
  const exclude = Array.isArray(input.exclude) ? input.exclude.filter((k): k is string => typeof k === "string") : [];
  const hits = store.memory.related(cleanText, [{ conversationId: row.id, home: row.cwd }], { exclude });
  const formatted = formatAutoRecall(hits);
  if (!formatted.text) return { keys: [] };
  log.info("memory", "recalled", { conversation: row.id, passages: formatted.count, chars: formatted.text.length });
  return { text: formatted.text, keys: formatted.keys };
}

export function handleMemoryDialog(
  ctx: Pick<GookoDialogContext, "home" | "store" | "dreams">,
  row: ConversationRow,
  method: string,
  input: Record<string, unknown>,
): unknown {
  switch (method) {
    case "recall_history":
      return recallHistory(ctx.store, row, input);
    case "read_history":
      return readHistory(ctx.store, row, input);
    case "recall_own_history":
      return recallOwnHistory(ctx.store, row, input);
    case "read_own_history":
      return readOwnHistory(ctx.store, row, input);
    case "memory_recall":
      return autoRecall(ctx.home, ctx.store, row, input);
    case "dream":
      return { text: ctx.dreams.start(row) };
    case "dream_report":
      return { reports: ctx.dreams.takeReports(row.id) };
    default:
      throw new Error(`unknown memory method: ${method}`);
  }
}
