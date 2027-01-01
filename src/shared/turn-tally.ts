// What a turn has come to, counted once on the server from its projected entries and hung on the entry it is true at,
// so an app reads it off the turn's last entry instead of working it out: how long the turn has taken (`turnMs`), what
// its calls changed for good (`tool_result.receipt`, joined with what the turn changed of the same thing before),
// which of its words are its answer (`reply`), which calls a stop broke off (`EntryStop.brokenOff`, and `ended` of the
// results that do not say so themselves), which turn it is, which thoughts led to a step, and what the wake-ups that began it say together
// (`lines` of a trigger or of results handed back). A turn here is what the apps show as one: the messages and results after the last thing shown that
// is neither (a message, a wake-up, a notice, a compaction its person asked for), or after a wake-up nothing is shown of. One that came by itself is a step of the
// turn it came in, as the conversation may outgrow its model several times before the turn is over.

import type { AssistantPart, ProjectedEntry, ToolEnd, TurnReply } from "../protocol.ts";
import { deletedKey, joinReceipts, type ToolReceipt } from "./receipts.ts";
import { DAY_MS } from "./step-time.ts";
import { joinTriggerLines, type TriggerLine } from "./system-trigger.ts";

/** The message a turn answers counts as its start only this close to its first reply; an older one is of another time. */
const MAX_ASKED_GAP_MS = 15 * 60 * 1000;

export interface TurnTally {
  /** The entry that began it; none before its first. */
  readonly turn?: string;
  /** Its newest entry. One that is hidden is of no turn, unless it began it. */
  readonly upTo?: number;
  /** Thoughts no step came of yet, by id. */
  readonly thoughts?: readonly string[];
  /** What of it would stand for it if it ended here; `open`: words that came next would be the same piece. */
  readonly reply?: TurnReply & { readonly open: boolean };
  /** When what the turn answers was stored: the message or notice before it, or the first of the wake-ups folded into it. */
  readonly askedAt?: number;
  /** Set while the last thing shown is a wake-up the turn folds in: what those folded so far say together. Another one right after joins them. */
  readonly said?: readonly TriggerLine[];
  /** When its first message was stored, and its last message or result. */
  readonly firstAt?: number;
  readonly lastAt?: number;
  /** How long it waited on its person (`ask_user` cards answered in it). */
  readonly waitedMs: number;
  /** What it changed for good so far, by `ToolReceipt.key`. */
  readonly receipts: ReadonlyMap<string, ToolReceipt>;
  /** The calls of its last message that made any, in order. */
  readonly calls: readonly TalliedCall[];
}

interface TalliedCall {
  readonly callId: string;
  /** An `ask_user` shown as a card, not as a step. */
  readonly card: boolean;
  /** It failed: how it ended, or for a result that does not say so itself whether it said why. */
  readonly failed?: ToolEnd | "said" | "silent";
  /** Its result is there. */
  readonly done?: true;
}

export const NEW_TURN: TurnTally = { waitedMs: 0, receipts: new Map(), calls: [] };

const isTime = (at: number | undefined): at is number => at !== undefined && Number.isFinite(at) && at > 0;

/** The tally with something stored at `at` counted as the turn's work. */
function workedUntil({ said: _, ...tally }: TurnTally, at: number | undefined): TurnTally {
  if (!isTime(at)) return tally;
  return { ...tally, firstAt: Math.min(tally.firstAt ?? at, at), lastAt: Math.max(tally.lastAt ?? at, at) };
}

/**
 * How long the turn has taken: from what it answers (or its first message, when that came long before) to its last
 * message or result, less the time it waited on its person. None under a second or from a day on.
 */
function elapsedMs(tally: TurnTally): number | undefined {
  const ms = tookMs(tally);
  return ms !== undefined && ms >= 1000 && ms < DAY_MS ? ms : undefined;
}

/** From when the turn counts. None before anything of it is stored. */
export function beganAt({ askedAt, firstAt }: TurnTally): number | undefined {
  if (firstAt === undefined) return askedAt;
  return askedAt !== undefined && askedAt <= firstAt && firstAt - askedAt <= MAX_ASKED_GAP_MS ? askedAt : firstAt;
}

export function tookMs(tally: TurnTally): number | undefined {
  const from = beganAt(tally);
  return tally.lastAt === undefined || from === undefined ? undefined : tally.lastAt - from - tally.waitedMs;
}

/**
 * The calls a stop broke off, among those that have a result. Results from before agents said how a call ended are told
 * by the last message that made any: its last step (it ran when the stop came), and one of its that failed without a
 * word. An earlier step that failed and said why did fail; a call without a result needs no telling.
 */
function brokenOff({ calls }: TurnTally): string[] {
  const steps = calls.filter(({ card, failed }) => !card || failed);
  return steps
    .filter(({ failed }, index) => failed === "stopped" || failed === "cut" || failed === "silent" || (failed === "said" && index === steps.length - 1))
    .map(({ callId }) => callId);
}

const isUntold = (entry: ProjectedEntry) => entry.kind === "tool_result" && entry.isError === true && !entry.ended;

/** Every failed result with how it ended: those of a turn that was stopped as `brokenOff` has it. `next`: what follows them. */
function withEnds(entries: ProjectedEntry[], next: () => readonly ProjectedEntry[]): ProjectedEntry[] {
  if (!entries.some(isUntold)) return entries;
  const stopped = new Set(
    [...entries, ...next()].flatMap((entry) => (entry.kind === "assistant" && entry.stop?.kind === "aborted" ? (entry.stop.brokenOff ?? []) : [])),
  );
  return entries.map((entry) =>
    entry.kind === "tool_result" && isUntold(entry) ? { ...entry, ended: stopped.has(entry.callId) ? "stopped" : "failed" } : entry,
  );
}

/** What was deleted is forgotten: saved again under its name, it is a new thing. */
function withReceipt(receipts: TurnTally["receipts"], receipt: ToolReceipt): TurnTally["receipts"] {
  const next = new Map([...receipts, [receipt.key, receipt]]);
  const gone = deletedKey(receipt);
  if (gone) next.delete(gone);
  return next;
}

/** What an entry says as a wake-up, when the turn after it takes it into its head. */
function wakeUpLine(entry: ProjectedEntry): TriggerLine | undefined {
  if (entry.kind === "trigger") return entry.absorb ? entry.line : undefined;
  return entry.kind === "notice" && entry.notice.kind === "notes" && entry.notice.absorb ? entry.notice.line : undefined;
}

function withLines(entry: ProjectedEntry, lines: readonly TriggerLine[]): ProjectedEntry {
  if (entry.kind === "trigger") return { ...entry, lines };
  return entry.kind === "notice" && entry.notice.kind === "notes" ? { ...entry, notice: { ...entry.notice, lines } } : entry;
}

/** One entry counted into its turn's tally, and the entry with what the turn has come to at it, and which turn that is. */
function tallyEntry(before: TurnTally, given: ProjectedEntry): { readonly tally: TurnTally; readonly entry: ProjectedEntry } {
  const counted = countEntry(before, given);
  const { entry } = counted;
  if (entry.kind === "hidden" && counted.tally === before) return counted;
  const tally = { ...counted.tally, upTo: entry.seq };
  const begins = tally.turn === undefined && !(entry.kind === "compaction" && entry.asked);
  const turn = tally.turn ?? (begins ? entry.id : undefined);
  return { tally: turn === undefined ? tally : { ...tally, turn }, entry: turn === undefined ? entry : { ...entry, turn } };
}

/** The calls of a message, each with the thoughts since the step before it. */
function ledBy(
  parts: readonly AssistantPart[],
  waiting: readonly string[],
): { readonly parts: readonly AssistantPart[]; readonly thoughts: readonly string[] } {
  let thoughts = waiting;
  const led = parts.map((part): AssistantPart => {
    if (part.type === "thinking" && part.id) thoughts = [...thoughts, part.id];
    if (part.type !== "tool_call" || part.questions?.length || thoughts.length === 0) return part;
    const given = thoughts;
    thoughts = [];
    return { ...part, thoughts: given };
  });
  return { parts: led, thoughts };
}

/**
 * What stands for the turn once these parts are in it: the last piece it said, with what goes on in it. Steps and
 * thoughts end a piece, and what comes before them is no answer; a card its person is shown ends one without that.
 */
function repliedWith(parts: readonly AssistantPart[], before: TurnTally["reply"]): TurnTally["reply"] {
  let reply = before;
  for (const part of parts) {
    if (part.type === "text") {
      if (part.text.trim() && part.id) reply = { from: reply?.open ? reply.from : part.id, done: true, open: true };
    } else if (reply && (part.type === "tool_call" || part.text.trim())) {
      const isCard = part.type === "tool_call" && Boolean(part.questions?.length);
      reply = { ...reply, done: reply.done && isCard, open: false };
    }
  }
  return reply;
}

const replyOf = ({ reply }: TurnTally): { readonly reply?: TurnReply } => (reply ? { reply: { from: reply.from, done: reply.done } } : {});

function countEntry(tally: TurnTally, entry: ProjectedEntry): { readonly tally: TurnTally; readonly entry: ProjectedEntry } {
  switch (entry.kind) {
    case "hidden":
      // Beside another wake-up, or before anything was done about a message, it adds nothing.
      if (!entry.begins || (tally.askedAt !== undefined && tally.firstAt === undefined)) return { tally, entry };
      return { tally: { ...NEW_TURN, ...(isTime(entry.timestamp) ? { askedAt: entry.timestamp } : {}) }, entry };
    case "trigger":
    case "user":
    case "notice": {
      const asked: TurnTally = { ...NEW_TURN, ...(isTime(entry.timestamp) ? { askedAt: entry.timestamp } : {}) };
      const line = wakeUpLine(entry);
      if (!line) return { tally: asked, entry };
      if (!tally.said) return { tally: { ...asked, said: [line] }, entry };
      const said = joinTriggerLines(tally.said, line);
      return { tally: { ...tally, said }, entry: withLines(entry, said) };
    }
    case "compaction": {
      // A step that is no work of the turn's: words after it are another piece, those before it still the answer.
      if (!entry.asked) return { tally: tally.reply ? { ...tally, reply: { ...tally.reply, open: false } } : tally, entry };
      // Before the first reply it is part of what the person waits for; after one, what follows is a turn of its own.
      const { said: _, ...waiting } = tally;
      return { tally: tally.firstAt === undefined ? waiting : NEW_TURN, entry };
    }
    case "assistant": {
      const calls = entry.parts.flatMap((part) => (part.type === "tool_call" ? [{ callId: part.callId, card: Boolean(part.questions?.length) }] : []));
      const led = ledBy(entry.parts, tally.thoughts ?? []);
      const said = repliedWith(entry.parts, tally.reply);
      const reply = said && entry.gaveWay ? { ...said, done: false } : said;
      const next: TurnTally = {
        ...workedUntil(tally, entry.timestamp),
        thoughts: led.thoughts,
        ...(reply ? { reply } : {}),
        ...(calls.length > 0 ? { calls } : {}),
      };
      const turnMs = elapsedMs(next);
      const broken = entry.stop?.kind === "aborted" ? brokenOff(next) : [];
      return {
        tally: next,
        entry: {
          ...entry,
          parts: led.parts,
          ...(turnMs !== undefined ? { turnMs } : {}),
          ...replyOf(next),
          ...(entry.stop?.kind === "aborted" && broken.length > 0 ? { stop: { ...entry.stop, brokenOff: broken } } : {}),
        },
      };
    }
    case "tool_result": {
      const receipt = entry.receipt && joinReceipts(tally.receipts.get(entry.receipt.key), entry.receipt);
      // A card's result comes when its person answers (or the wait runs out): their time, not the turn's.
      const card = !entry.isError && tally.calls.some((call) => call.card && call.callId === entry.callId);
      const worked: TurnTally = card ? tally : workedUntil(tally, entry.timestamp);
      const turnMs = elapsedMs(worked);
      const failed: Pick<TalliedCall, "failed"> = entry.isError ? { failed: entry.ended ?? (entry.output ? "said" : "silent") } : {};
      return {
        tally: {
          ...worked,
          ...(card && entry.answers?.length ? { waitedMs: tally.waitedMs + (entry.durationMs ?? 0) } : {}),
          ...(receipt ? { receipts: withReceipt(tally.receipts, receipt) } : {}),
          calls: tally.calls.map((call) => (call.callId === entry.callId ? { ...call, done: true, ...failed } : call)),
        },
        entry: { ...entry, ...(receipt ? { receipt } : {}), ...(turnMs !== undefined ? { turnMs } : {}), ...replyOf(tally) },
      };
    }
  }
}

/**
 * A run of entries, oldest first, each with what its turn has come to at it. `before`: the tally the run goes on from.
 * `after`: what is stored after the run, asked for only when it holds a failed result that does not say how it ended.
 */
export function tallyEntries(
  entries: readonly ProjectedEntry[],
  before: TurnTally = NEW_TURN,
  after: () => readonly ProjectedEntry[] = () => [],
): { readonly entries: ProjectedEntry[]; readonly tally: TurnTally } {
  let tally = before;
  const out = entries.map((entry) => {
    const counted = tallyEntry(tally, entry);
    tally = counted.tally;
    return counted.entry;
  });
  return { entries: withEnds(out, () => tallyEntries(after(), tally).entries), tally };
}

/**
 * Where the last turn of a run of entries begins, when that is certain without the entries before the run: at a message
 * or a notice of its own, or at the first of the wake-ups (shown or not) and compactions asked for right after a turn's work.
 */
export function lastTurnStart(entries: readonly ProjectedEntry[]): number | undefined {
  let opening: number | undefined;
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i]!;
    if (wakeUpLine(entry) || (entry.kind === "compaction" && entry.asked) || (entry.kind === "hidden" && entry.begins)) opening = i;
    else if (entry.kind === "user" || entry.kind === "notice" || entry.kind === "trigger") return i;
    else if (entry.kind !== "hidden" && entry.kind !== "compaction" && opening !== undefined) return opening;
  }
  return undefined;
}
