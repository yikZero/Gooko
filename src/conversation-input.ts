// Command input preparation, and one-way prompt rendering.
// Plain-text owner chat carries zero markers; inputs with files or a quote and non-chat inputs use `<!--gooko:cmd <key>-->`.

import type { Accepted } from "./agent/process.ts";
import { failedAck, REFUSALS } from "./command-refusals.ts";
import type { CommandActor } from "./conversation-fit.ts";
import { formatFilesForPiPrompt } from "./files/user-entry.ts";
import {
  formatAnswerForModel,
  formatCommandKeyMarker,
  formatPeerPromptBody,
  senderFromInput,
  stripAssistantPrefix,
  stripCommandKeyMarker,
} from "./gooko/input-format.ts";
import type { GookoHome } from "./home.ts";
import { pick } from "./local-text.ts";
import type {
  AnswerItem,
  ClientContext,
  Command,
  FileObject,
  InputDetails,
  InputIntent,
  InputOrigin,
  MessageQuote,
  QueuedSender,
  QueueMode,
  ServerMessage,
} from "./protocol.ts";
import { quoteForModel } from "./shared/message-quote.ts";
import { briefWithPersonWords } from "./shared/person-words.ts";
import type { RpcResult } from "./shared/rpc-contracts.ts";
import type { CommandRecordMeta } from "./store.ts";

export interface CommandInputMeta {
  readonly origin?: InputOrigin;
  readonly intent?: InputIntent;
  readonly details?: InputDetails;
  readonly sender?: QueuedSender;
  /** The person's own words that go along with an assistant's message (src/shared/person-words.ts). */
  readonly said?: readonly string[];
  /** True when Pi should receive `[From assistant X]\n` before the peer prompt body. */
  readonly includeAssistantPrefix?: boolean;
  /** If true, refuse cleanly at delivery time (`not_running`) unless the conversation is currently running a turn. */
  readonly onlyIfRunning?: boolean;
  /** Refused rather than taking up again what its person finished, also when that is while it waits (they did not ask for it). */
  readonly onlyIfOpen?: boolean;
}

export interface PreparedCommand {
  readonly origin: InputOrigin;
  readonly intent: InputIntent;
  readonly details?: InputDetails;
  readonly sender?: QueuedSender;
  readonly answers?: readonly AnswerItem[];
  readonly files?: readonly FileObject[];
  readonly quote?: MessageQuote;
  readonly said?: readonly string[];
  /** Clean display text (without key marker or `[From assistant X]` prefix). */
  readonly displayText: string;
  /** The prompt as the agent gets it, with the paths of its files. Plain-text owner chat carries no marker. */
  readonly rawMessage: string;
  readonly includeAssistantPrefix?: boolean;
  readonly onlyIfRunning?: boolean;
  readonly onlyIfOpen?: boolean;
  readonly recordMeta: CommandRecordMeta;
}

export type MessageCommand = Exclude<Command, { readonly type: "abort" }>;

/** Resolves origin, intent, details, display text, and one-way Pi prompt string for a non-abort command. */
export function prepareCommandInput(
  home: Pick<GookoHome, "root" | "sessionsDir">,
  key: string,
  conversationId: string,
  command: MessageCommand,
  actor: CommandActor,
  client?: ClientContext,
  meta?: CommandInputMeta,
  resolvedFiles?: readonly FileObject[],
): PreparedCommand {
  if (command.type === "answer") {
    const displayText = formatAnswerForModel(command.answers, command.note, client?.language);
    const details: InputDetails = {
      kind: "answer",
      request: command.request,
      answers: command.answers,
      ...(command.note ? { note: command.note } : {}),
    };
    return {
      origin: "owner",
      intent: "answer",
      details,
      answers: command.answers,
      displayText,
      rawMessage: formatCommandKeyMarker(key, displayText),
      recordMeta: { origin: "owner", intent: "answer", details },
    };
  }

  const origin: InputOrigin = meta?.origin ?? (actor.kind === "assistant" ? `assistant:${actor.conversationId}` : actor.kind === "system" ? "system" : "owner");
  const intent: InputIntent = meta?.intent ?? (origin.startsWith("assistant:") ? "peer" : origin === "system" ? "job" : "chat");
  const details = meta?.details;
  const sender = meta?.sender ?? senderFromInput(origin, intent, details, conversationId);
  const files = resolvedFiles?.length ? resolvedFiles : undefined;

  if (intent === "chat" && origin === "owner") {
    const { quote } = command;
    if (!files && !quote) {
      // Plain-text owner chat carries zero markers.
      return {
        origin,
        intent,
        displayText: command.message,
        rawMessage: command.message,
        recordMeta: { origin, intent },
      };
    }
    // Owner chat WITH files or a quote reuses the sole `<!--gooko:cmd <key>-->` marker so UI & server readers project clean text from `commands.command`.
    const cleanText = stripCommandKeyMarker(command.message);
    const withPaths = files ? formatFilesForPiPrompt(home, conversationId, cleanText, files) : cleanText;
    return {
      origin,
      intent,
      ...(files ? { files } : {}),
      ...(quote ? { quote } : {}),
      displayText: cleanText,
      rawMessage: formatCommandKeyMarker(key, quoteForModel(quote, withPaths)),
      recordMeta: { origin, intent, ...(files ? { files } : {}) },
    };
  }

  const said = meta?.said;
  const bodyForPi =
    intent === "peer" && sender
      ? formatPeerPromptBody(briefWithPersonWords(command.message, said), sender.name, meta?.includeAssistantPrefix)
      : stripCommandKeyMarker(command.message);
  const withPaths = files ? formatFilesForPiPrompt(home, conversationId, bodyForPi, files) : bodyForPi;
  const rawMessage = formatCommandKeyMarker(key, withPaths);
  const displayText = intent === "peer" ? stripAssistantPrefix(stripCommandKeyMarker(command.message)) : stripCommandKeyMarker(command.message);
  return {
    origin,
    intent,
    ...(details ? { details } : {}),
    ...(sender ? { sender } : {}),
    ...(files ? { files } : {}),
    ...(said ? { said } : {}),
    displayText,
    rawMessage,
    ...(meta?.includeAssistantPrefix ? { includeAssistantPrefix: true } : {}),
    ...(meta?.onlyIfRunning ? { onlyIfRunning: true } : {}),
    ...(meta?.onlyIfOpen ? { onlyIfOpen: true } : {}),
    recordMeta: { origin, intent, ...(details ? { details } : {}), ...(files ? { files } : {}) },
  };
}

/** What a message's sender is told became of it, from what the agent said and where the message waits. */
export function ackDispositionOf(disposition: Accepted | undefined, mode: QueueMode): "started" | "queued" | "steered" | undefined {
  if (disposition === "started") return "started";
  if (disposition === "queued") return mode === "steer" ? "steered" : "queued";
  return undefined;
}

/** Human-visible text for an interrupted late-failed command (empty for system wakes, handovers, and peer prompts). */
export function interruptedFallbackText(prepared: PreparedCommand): string {
  if (prepared.origin !== "owner" || prepared.intent === "handover") return "";
  if (prepared.displayText.trim()) return prepared.displayText;
  return prepared.files?.length ? prepared.files.map((file) => file.name).join(", ") : "";
}

/** With the agent: in the conversation, or about to be. */
const TAKEN = new Set(["sent", "delivered"]);
/** It was, and is with its person again: every device shows it as unsent, until one took it back or let go of it. */
const GIVEN_BACK: Partial<Record<string, "unsent" | "taken">> = { interrupted: "unsent", dismissed: "taken" };

/** Answers a retried command key from its stored state, before checking live refusal conditions. */
export function previousCommandAck(
  key: string,
  conversation: string,
  previous: { readonly state: string; readonly error: string | null; readonly conversation: string },
  inFlight: ReadonlySet<string>,
  handoff: { toldAccepted(key: string): void } | undefined,
  language?: ClientContext["language"],
): Extract<ServerMessage, { readonly t: "ack" }> {
  // Nobody hears what became of a command of another conversation.
  if (previous.conversation !== conversation) return failedAck(key, pick(REFUSALS.notSent, language));
  if (TAKEN.has(previous.state) || (previous.state === "pending" && inFlight.has(key))) {
    handoff?.toldAccepted(key);
    return { t: "ack", key, status: "duplicate" };
  }
  const givenBack = GIVEN_BACK[previous.state];
  if (givenBack) return { t: "ack", key, status: "duplicate", givenBack };
  const known = previous.state === "failed" || previous.state === "cancelled";
  return failedAck(key, (known && previous.error) || pick(known ? REFUSALS.notSent : REFUSALS.unconfirmed, language));
}

/** `previousCommandAck`, for an app that only asks (`conversations.commands.get`). */
export function received(...asked: Parameters<typeof previousCommandAck>): RpcResult<"conversations.commands.get"> {
  const { status, error, givenBack } = previousCommandAck(...asked);
  return { received: status === "duplicate", ...(givenBack ? { givenBack } : {}), ...(error ? { error } : {}) };
}
