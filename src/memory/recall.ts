// What a long-term conversation can look up of its own past word for word (recall_history / read_history), and which
// of them, left alone, are big enough to compact before their person comes back (`/gooko-tidy`, docs/memory.md).

import { join } from "node:path";
import { clientError } from "../client-errors.ts";
import { projectUserText } from "../files/user-entry.ts";
import type { GookoDialogContext } from "../gooko/dialog.ts";
import { parseCommandKeyMarker } from "../gooko/input-format.ts";
import type { GookoHome } from "../home.ts";
import { log } from "../log.ts";
import { settingsFor } from "../settings.ts";
import { cut, cutLine, isFailedToolResultEntry, safeTail } from "../shared/message-format.ts";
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

const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content
          .map((block: { type?: string; text?: string; name?: string; arguments?: unknown }) =>
            block?.type === "text" ? (block.text ?? "") : block?.type === "toolCall" ? callText(block.name ?? "tool", block.arguments) : "",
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

/** One stored entry as a line of plain text, or undefined for what is not part of the conversation. */
function entryLine(entry: EntryRow, who: (role: "user" | "assistant") => string, commandMessage?: string): string | undefined {
  const e = entry.entry as EntryLike;
  const formatted = formatLocalTimestamp(e?.timestamp);
  const at = `#${entry.seq} ${formatted ? `${formatted} ` : ""}`;
  if (e?.type === "compaction") return `${at}(compacted here)`;
  if (e?.type === "custom_message" && e.display) return `${at}note: ${cut(textOf(e.content), 1500)}`;
  const m = e?.type === "message" ? e.message : undefined;
  if (!m) return undefined;
  if (m.role === "user") {
    const clean = projectUserText(textOf(m.content), commandMessage, { stripCommandKey: Boolean(entry.commandKey) });
    return `${at}${who("user")}: ${cut(clean, 4000)}`;
  }
  if (m.role === "assistant") {
    // A reply that was stopped or whose request failed often has no words at all.
    const ended = m.stopReason === "aborted" ? "(stopped)" : m.stopReason === "error" ? `(FAILED: ${cutLine(m.errorMessage ?? "error", 300)})` : "";
    const text = [cut(textOf(m.content), 4000), ended].filter(Boolean).join("\n");
    return text ? `${at}${who("assistant")}: ${text}` : undefined;
  }
  if (m.role === "toolResult") {
    const failed = isFailedToolResultEntry({ message: m });
    return `${at}${m.toolName ?? "tool"} ${failed ? "FAILED" : "result"}: ${resultText(textOf(m.content), failed)}`;
  }
  return undefined;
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

export function recallHistory(store: Store, row: ConversationRow, input: { query?: unknown; everywhere?: unknown; project?: unknown; since?: unknown }) {
  const query = typeof input.query === "string" ? input.query.trim() : "";
  if (!query) throw new Error("query is required");
  const project = typeof input.project === "string" ? input.project.trim() : "";
  const sinceMs = typeof input.since === "string" && input.since.trim() ? Date.parse(input.since) : undefined;
  if (Number.isNaN(sinceMs)) throw new Error("since is a time: ISO-8601 with its offset");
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
  input: { seq?: unknown; conversation?: unknown; before?: unknown; after?: unknown },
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
  const span = (raw: unknown, unsaid = 6) => Math.max(0, Math.min(30, Number.isFinite(Number(raw)) ? Number(raw) : unsaid));
  const around = store.entriesAround(id, seq, span(input.before, latest ? 30 : 6), span(input.after));
  const cmdMeta = store.commandMetaBatch(around.entries.map((e) => e.commandKey ?? ""));
  const rendered = around.entries.flatMap((e) => {
    const cmdMessage = e.commandKey ? cmdMeta.get(e.commandKey)?.commandMessage : undefined;
    const line = entryLine(e, (role) => speaker(store, row.id, where, role, e.origin), cmdMessage);
    return line ? [{ seq: e.seq, line }] : [];
  });
  if (rendered.length === 0) return { conversation: id, messages: [] };
  // Anchor on the requested `seq` (or closest entry) and expand outward within the char budget so the match is never dropped.
  let anchor = rendered.findIndex((item) => item.seq >= seq);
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
  const from = start === 0 ? around.entries[0]! : rendered[start]!;
  const to = end === rendered.length - 1 ? around.entries.at(-1)! : rendered[end]!;
  const outside = store.messagesOutside(id, from.seq, to.seq);
  return {
    conversation: id,
    messages: rendered.slice(start, end + 1).map((item) => item.line),
    ...(outside.older > 0 ? { older: outside.older } : {}),
    ...(outside.newer > 0 ? { newer: outside.newer, newest: formatLocalTimestamp(outside.newestAt ?? undefined) } : {}),
  };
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
