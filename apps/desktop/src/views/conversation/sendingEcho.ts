// A message sent from this window, drawn at once where it will wait (at the tail when it starts a turn, among the queued
// ones behind a turn that runs), so that a send never waits on the round trip to appear.
// The host lists it before it answers (`HandoffMessage`), as it does one from any other device, so this window draws
// its own only until the answer. The command's key says which message is which, all the way to its stored entry.
// Pure helpers: the root tests import this file, so no `@/` alias here.

import type {
  AnswerItem,
  FileObject,
  HandoffMessage,
  InputDetails,
  MessageQuote,
  ProjectedEntry,
  QueuedMessage,
  QueuedSender,
} from "../../../../../src/protocol.ts";
import { compactCommand } from "../../../../../src/shared/compact-command.ts";
import type { SystemTrigger } from "../../../../../src/shared/system-trigger.ts";

export interface SendingMessage {
  readonly key: string;
  readonly conversation: string;
  /** Where it waits, as the host will say (`HandoffMessage.mode`); left out, it starts a turn. */
  readonly mode?: HandoffMessage["mode"];
  readonly text: string;
  readonly files?: readonly FileObject[];
  readonly quote?: MessageQuote;
  /** An assistant's or system's message the host holds (`HandoffMessage.sender`). */
  readonly sender?: QueuedSender;
  readonly said?: readonly string[];
  readonly details?: InputDetails;
  /** Set when it is Gooko waking the agent, not a message (`HandoffMessage.trigger`). */
  readonly trigger?: SystemTrigger;
  readonly answers?: readonly AnswerItem[];
}

export type ProjectedUserEntry = Extract<ProjectedEntry, { readonly kind: "user" }>;

/** Words of the person's own: not an assistant's, Gooko's or the answer to a card. */
export const isOwnWords = ({ sender, trigger, answers }: Pick<QueuedMessage, "sender" | "trigger" | "answers">): boolean => !sender && !trigger && !answers;

/**
 * Whether the answer being given ends for one of these (`MessageQueue.isUrgent`): for words of the person's own that the
 * turn reads next, so not for what waits behind a `/compact`.
 */
export function endsAnswer(steers: readonly QueuedMessage[]): boolean {
  const compaction = steers.findIndex(({ text }) => compactCommand(text));
  return (compaction < 0 ? steers : steers.slice(0, compaction)).some(isOwnWords);
}

/** Whether it still waits for the turn to end, and so can be rewritten: not once it is sent now, from whichever device. */
export const canBeEdited = (id: string, queue: readonly QueuedMessage[]): boolean => queue.some((item) => item.id === id && item.mode === "follow_up");

/** Whether an edit of a queued message holds something the message did not: other words, or a file put to it (one on its way up has no id yet). */
export function wasEdited(
  item: Pick<QueuedMessage, "text" | "files">,
  text: string,
  attachments: readonly { readonly uploaded?: { readonly id: string } }[],
): boolean {
  const words = text.trim();
  if (words && words !== item.text.trim()) return true;
  return attachments.some(({ uploaded }) => !uploaded || !item.files?.some((file) => file.id === uploaded.id));
}

/** Always the same one, so that what is drawn from it is not drawn again with each entry. */
const NONE: readonly QueuedMessage[] = [];

/** The commands in the queue or the conversation by now: what sent them is not on its way any more. */
function arrivedKeys(entries: readonly ProjectedEntry[], queue: readonly QueuedMessage[]): Set<string> {
  const keys = new Set(queue.map((item) => item.id));
  for (const entry of entries) if ((entry.kind === "user" || entry.kind === "trigger") && entry.key) keys.add(entry.key);
  return keys;
}

/** The agent's queue without what is in the conversation by now: the host tells of the two one after the other. */
export function notStored(queue: readonly QueuedMessage[], entries: readonly ProjectedEntry[]): readonly QueuedMessage[] {
  if (queue.length === 0) return queue;
  const there = arrivedKeys(entries, []);
  return queue.some((item) => there.has(item.id)) ? queue.filter((item) => !there.has(item.id)) : queue;
}

/** This window's messages to `conversation` that the host has not listed yet. */
const unlisted = (local: readonly SendingMessage[], handoff: readonly HandoffMessage[], conversation: string): SendingMessage[] =>
  local.filter((item) => item.conversation === conversation && !handoff.some((held) => held.key === item.key));

/**
 * What waits at the tail, oldest first: the host's waiting messages that start a turn, then this window's the host has
 * not listed yet. Not one the host will queue (`queueingMessages`), nor one that is in the queue or the conversation by now.
 */
export function outgoingMessages(
  local: readonly SendingMessage[],
  handoff: readonly HandoffMessage[],
  conversation: string,
  entries: readonly ProjectedEntry[],
  queue: readonly QueuedMessage[],
): SendingMessage[] {
  // The row this window drew stays the same one once the host lists it.
  const host = handoff
    .filter((item) => item.mode === "prompt")
    .map((item): SendingMessage => local.find((mine) => mine.key === item.key) ?? { ...item, conversation });
  const waiting = [...host, ...unlisted(local, handoff, conversation).filter(({ mode = "prompt" }) => mode === "prompt")];
  if (waiting.length === 0) return waiting;
  const there = arrivedKeys(entries, queue);
  return waiting.filter((item) => !there.has(item.key));
}

/**
 * What waits to be queued, as the queue shows it (the agent does not have it yet: nothing to edit), oldest first: what
 * the host holds, then this window's it has not listed yet.
 */
export function queueingMessages(
  local: readonly SendingMessage[],
  handoff: readonly HandoffMessage[],
  conversation: string,
  entries: readonly ProjectedEntry[],
  queue: readonly QueuedMessage[],
): readonly QueuedMessage[] {
  const host = handoff.flatMap(({ key: _key, mode, ...item }): QueuedMessage[] => (mode === "prompt" ? [] : [{ ...item, mode }]));
  // A queue shows no times: the host's own comes with its list.
  const mine = unlisted(local, handoff, conversation).flatMap(({ key, conversation: _here, mode = "prompt", ...item }): QueuedMessage[] =>
    mode === "prompt" ? [] : [{ ...item, id: key, mode, createdAt: 0 }],
  );
  if (mine.length === 0) return host.length === 0 ? NONE : host;
  const there = arrivedKeys(entries, queue);
  return [...host, ...mine.filter((item) => !there.has(item.id))];
}

/** Builds a clean protocol v12 `user` `ProjectedEntry` for optimistic sending / pending steer bubbles. */
export function sendingEntry(item: Omit<SendingMessage, "conversation">): ProjectedUserEntry {
  const peer = item.sender?.kind === "assistant" ? { id: item.sender.id, conversationId: item.sender.conversationId, name: item.sender.name } : undefined;
  return {
    seq: 0,
    id: `sending-${item.key}`,
    kind: "user",
    text: item.text,
    ...(item.files?.length ? { files: item.files } : {}),
    ...(item.quote ? { quote: item.quote } : {}),
    ...(peer ? { peer } : {}),
    ...(peer && item.said ? { said: item.said } : {}),
    ...(item.answers?.length ? { answers: item.answers } : {}),
  };
}
