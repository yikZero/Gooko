// Builds every push event from the conversation it is about (docs/plans/2026-12-20-push-notices.md, D8). The triggers
// say only when to tell and what the words are; who the sender is, which device started the turn and how urgent it is
// come from here, so no trigger can forget one of them.
import { assistantSlugFromId } from "../assistant.ts";
import type { AttentionRow } from "../attention/store.ts";
import type { ConversationHost } from "../conversations.ts";
import { readIdentity } from "../gooko/identity.ts";
import type { GookoHome } from "../home.ts";
import type { NotificationReply, QuestionAttentionPayload } from "../protocol.ts";
import { isMainId } from "../shared/conversation-ids.ts";
import { plainPreview } from "../shared/plain-preview.ts";
import type { Store } from "../store.ts";
import type { PushNotificationKind } from "./crypto.ts";
import type { NoticeAsk } from "./ledger.ts";
import type { PushNotifyEvent, TimeSensitiveSource } from "./routing.ts";
import type { TimeSensitiveReplies } from "./time-sensitive.ts";

/** What the server has for building events: the conversations, the person's identity, the live turns and their marks. */
export interface NoticeSources {
  readonly home: Pick<GookoHome, "root">;
  readonly store: Pick<Store, "conversation"> & { readonly attention: Pick<Store["attention"], "hasOpen"> };
  /** Needed only for events that come from a turn (`NoticeWords.turn`). */
  readonly host?: Pick<ConversationHost, "lastClient"> & Partial<Pick<ConversationHost, "runningActors" | "lastTurnActor">>;
  /** The turns an agent marked time-sensitive (`mark_time_sensitive`). */
  readonly marks?: Pick<TimeSensitiveReplies, "has">;
}

/**
 * The turn an event comes from. `"running"`: an in-turn card; who drives it and whether it is marked are read now, and
 * the mark stays for the turn's end. A settled turn gives its actors and whether it took a mark.
 */
export type NoticeTurn = "running" | { readonly actors: readonly { readonly kind: string }[]; readonly marked: boolean };

/** What a trigger knows: the words, and what they are about. */
export interface NoticeWords {
  /** As it was written, Markdown and all: `pushEvent` makes the line a notification shows of it. */
  readonly body: string;
  readonly kind: PushNotificationKind;
  /** Instead of the conversation's own title (a routine's name, a task's title). */
  readonly title?: string;
  /** What this tells of (plan D6): `ask:<callId>`, `turn:<fromSeq>`, `run:<runId>`. */
  readonly subject?: string;
  /** The cards a turn's end parked on (`ask:<callId>`), when it parked only on cards. */
  readonly covers?: readonly string[];
  /** An emergency known without a turn: a routine its person asked to hear from at once, a run's judged notify_user. */
  readonly timeSensitive?: TimeSensitiveSource;
  readonly turn?: NoticeTurn;
  /** The card these words ask, when they say its question: what can be sent from the notification answers it (`replyToCard`), and it goes with the card. */
  readonly card?: NoticeCard;
}

type NoticeCard = Pick<AttentionRow, "id" | "kind" | "payload" | "expiresAt">;

/**
 * What the notification of a card can send: the answer, when the card is one question with choices, which the
 * notification then shows whole. Nothing, so it only opens the conversation, for all that has to be looked at first: an
 * approval, a server update, a secret, what the server asks before it acts (`confirmInTurn`: its card ends with its
 * call), and a card with more questions or with several choices to one.
 */
function replyToCard(card: NoticeCard): NotificationReply | undefined {
  if (card.kind !== "question" || card.expiresAt !== null) return undefined;
  const [asked, ...more] = (card.payload as QuestionAttentionPayload).questions;
  if (!asked || more.length > 0 || asked.kind !== "decision" || asked.multiSelect) return undefined;
  const { header, question, options } = asked;
  return { question: { request: card.id, ...(header ? { header } : {}), question, options: options.map((option) => option.title) } };
}

/** What a notice keeps of the card it asks. */
function askedCard(card: NoticeCard): NoticeAsk {
  const [asked] = card.kind === "question" ? (card.payload as QuestionAttentionPayload).questions : [];
  const recommended = asked?.options.find((option) => option.recommended)?.title;
  return { id: card.id, ...(recommended ? { recommended } : {}) };
}

/** Who drove the turn that asked: the one running, or the last one, which may end before its card is told of. */
function askingActors(host: NoticeSources["host"], id: string): readonly { readonly kind: string }[] {
  const running = host?.runningActors?.(id) ?? [];
  const last = host?.lastTurnActor?.(id);
  return running.length > 0 || !last ? running : [last];
}

/**
 * The push event for something new in a person's conversation. A conversation without a row (or a background run's)
 * is told as a main or an assistant conversation by its id. The title is the caller's, else the row's, else the
 * person's Gooko for their main conversation, else "Gooko". The initiating device is the last interactive client, and
 * only when the person drove the turn: a background wake started nothing on any device.
 */
export function pushEvent(sources: NoticeSources, userId: string, conversationId: string, words: NoticeWords): PushNotifyEvent {
  const row = sources.store.conversation(conversationId);
  const kind = row?.kind === "main" || row?.kind === "assistant" || row?.kind === "session" ? row.kind : isMainId(conversationId) ? "main" : "assistant";
  const senderId = kind === "assistant" ? (assistantSlugFromId(conversationId) ?? conversationId) : kind;
  const title = words.title || row?.title || (kind === "main" ? readIdentity(sources.home, userId).name : "Gooko");
  const { turn } = words;
  const actors = turn === "running" ? askingActors(sources.host, conversationId) : (turn?.actors ?? []);
  const client = actors.some((actor) => actor.kind === "owner") ? sources.host?.lastClient(conversationId) : undefined;
  const marked = turn === "running" ? sources.marks?.has(conversationId) === true : turn?.marked === true;
  // A message beside an open card would put that card away unread (`applyInputToAttention`): whatever these words are
  // about, and also when the trigger did not name the card.
  const reply = words.card ? replyToCard(words.card) : sources.store.attention.hasOpen(conversationId) ? undefined : {};
  const timeSensitive = words.timeSensitive ?? (marked ? "judged" : undefined);
  return {
    userId,
    conversationId,
    conversationKind: kind,
    senderId,
    title,
    body: plainPreview(words.body),
    kind: words.kind,
    ...(client?.deviceId ? { initiatorDeviceId: client.deviceId } : {}),
    ...(client?.platform ? { initiatorPlatform: client.platform } : {}),
    ...(timeSensitive ? { timeSensitive } : {}),
    ...(words.subject ? { subject: words.subject } : {}),
    ...(words.covers ? { covers: words.covers } : {}),
    ...(reply ? { reply } : {}),
    ...(words.card ? { asks: askedCard(words.card) } : {}),
  };
}
