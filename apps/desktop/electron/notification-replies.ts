// Sends what the person wrote or chose on a notification, over the app's own connection and without a window
// (docs/guardrails/push-and-presence.md, I15). It is kept on disk from the moment it was written until the server
// answers: what does not get through goes in that conversation's input box, also after a crash, and a notification says so.
// Once it was sent, only the server knows whether it has it: it is asked again under the same key, however long the
// connection was gone or the app closed, and nothing is said to be unsent before it answered.
import { randomUUID } from "node:crypto";
import type { ClientMessage, Command, NotificationReply, ServerMessage } from "../../../src/protocol.ts";
import { requestFrame } from "../../../src/shared/request-frame.ts";
import { handleIpc, type IpcRegistrar, onIpc, type Trusted } from "./ipc-main.ts";
import { textLanguage } from "./main-text.ts";

/** What was written on a notification and the server has not taken. */
export interface UnsentReply {
  readonly key: string;
  readonly conversationId: string;
  readonly text: string;
  /** The card it answers, to send it again as that answer. */
  readonly question?: NonNullable<NotificationReply["question"]>;
  /** It was sent and not answered: the server may have it. */
  readonly sent?: true;
}

export interface NotificationAnswer {
  readonly conversationId: string;
  readonly text: string;
  /** The card it answers; without one it is a message. */
  readonly question?: NotificationReply["question"];
  /** It was picked from the card's choices, not written: when it does not get through the card still offers it. */
  readonly chosen?: boolean;
}

/** As long as a reply from the iPhone's notification waits for its connection (ReplySender.swift). */
const GIVE_UP_MS = 20_000;

export interface NotificationReplyDeps {
  readonly connection: () => { send(message: ClientMessage): boolean; reconnectNow(): void } | undefined;
  /** False once this Mac is known to have no server: what is written then would go to whoever pairs next. */
  readonly paired: () => boolean;
  /** Tells the server that someone is at this Mac; false when it is locked, where anyone could have written it. */
  readonly someoneHere: () => boolean;
  readonly windowState: {
    get(): { readonly unsentReplies?: readonly UnsentReply[] };
    remember(patch: { unsentReplies: readonly UnsentReply[] }): void;
    flush(): void;
  };
  /** `reason`: the server's own words, when it was the server that refused. */
  readonly onNotSent: (answer: NotificationAnswer, reason?: string) => void;
  readonly giveUpMs?: number;
}

interface Waiting {
  readonly answer: NotificationAnswer;
  sent: boolean;
  /** Runs only while it was not sent. */
  giveUp?: ReturnType<typeof setTimeout>;
}

const commandOf = ({ text, question }: NotificationAnswer): Command => {
  if (!question) return { type: "prompt", message: text };
  const { request, header, question: asked } = question;
  return { type: "answer", request, answers: [{ ...(header ? { header } : {}), question: asked, answer: text }] };
};

export function createNotificationReplies(deps: NotificationReplyDeps) {
  const waiting = new Map<string, Waiting>();
  const kept = () => deps.windowState.get().unsentReplies ?? [];
  const keep = (unsentReplies: readonly UnsentReply[]): void => {
    deps.windowState.remember({ unsentReplies });
    deps.windowState.flush();
  };
  const drop = (keys: readonly string[]): void => {
    const left = kept().filter(({ key }) => !keys.includes(key));
    if (left.length < kept().length) keep(left);
  };
  const markSent = (key: string, reply: Waiting | undefined, sent: boolean): void => {
    if (reply) reply.sent = sent;
    if (!kept().some((unsent) => unsent.key === key && Boolean(unsent.sent) !== sent)) return;
    keep(
      kept().map((unsent) => {
        if (unsent.key !== key) return unsent;
        const { sent: _before, ...rest } = unsent;
        return sent ? { ...rest, sent } : rest;
      }),
    );
  };

  const settle = (key: string): Waiting | undefined => {
    const reply = waiting.get(key);
    clearTimeout(reply?.giveUp);
    waiting.delete(key);
    return reply;
  };

  const fail = (key: string, reason?: string): void => {
    const reply = settle(key);
    markSent(key, reply, false);
    if (reply) deps.onNotSent(reply.answer, reason);
  };

  const giveUpLater = (key: string, reply: Waiting): void => {
    reply.giveUp ??= setTimeout(() => fail(key), deps.giveUpMs ?? GIVE_UP_MS);
  };

  /** Under one key however often: the server never takes it twice. */
  const attempt = (key: string, reply: Waiting): boolean => {
    const { conversationId } = reply.answer;
    const connection = deps.connection();
    // The read first, and once: it is about what was there before the reply.
    if (!reply.sent) connection?.send(requestFrame(randomUUID(), "conversations.markRead", { id: conversationId }));
    const command = commandOf(reply.answer);
    const gone = connection?.send({ t: "command", key, conversation: conversationId, command, language: textLanguage() }) === true;
    if (gone) {
      clearTimeout(reply.giveUp);
      reply.giveUp = undefined;
      markSent(key, reply, true);
    } else if (!reply.sent) giveUpLater(key, reply);
    return gone;
  };

  /** What is to go in the input boxes; it stays here until the window says that it is there (`placed`). */
  const unsent = (): UnsentReply[] => kept().filter(({ key, sent }) => !sent && !waiting.has(key));
  const placed = (keys: readonly string[]): void => drop(keys.filter((key) => !waiting.has(key)));

  return {
    deliver(written: NotificationAnswer): void {
      const text = written.text.trim();
      if (!text) return;
      const answer = { ...written, text };
      if (!deps.paired()) {
        deps.onNotSent(answer);
        return;
      }
      const key = randomUUID();
      const reply: Waiting = { answer, sent: false };
      waiting.set(key, reply);
      const { conversationId, question } = written;
      if (!written.chosen) keep([...kept(), { key, conversationId, text, ...(question ? { question } : {}) }]);
      if (!deps.someoneHere()) fail(key);
      else if (!attempt(key, reply)) deps.connection()?.reconnectNow();
    },
    acked(message: Extract<ServerMessage, { t: "ack" }>): void {
      const reply = waiting.get(message.key);
      if (!reply) return;
      // Restarting: nothing of it was recorded, and it goes again once the server is back.
      if (message.status === "restarting" || message.restarting) {
        markSent(message.key, reply, false);
        giveUpLater(message.key, reply);
      } else if (message.status === "failed") fail(message.key, message.error);
      else {
        settle(message.key);
        drop([message.key]);
      }
    },
    connected(on: boolean): void {
      // Sent by a run of the app that ended before the answer came.
      if (on) for (const { key, sent, ...answer } of kept()) if (sent && !waiting.has(key)) waiting.set(key, { answer, sent });
      for (const [key, reply] of waiting) {
        if (on) attempt(key, reply);
        else if (!reply.sent) giveUpLater(key, reply);
      }
    },
    unsent,
    placed,
    registerIpc: (ipcMain: IpcRegistrar, trusted: Trusted) => [
      ...handleIpc(ipcMain, { "gooko:getUnsentReplies": (event) => (trusted(event) ? unsent() : []) }),
      ...onIpc(ipcMain, {
        "gooko:repliesPlaced": (event, keys) => {
          if (trusted(event) && Array.isArray(keys)) placed(keys);
        },
      }),
    ],
    /** This device is no longer that person's. */
    forget(): void {
      for (const key of waiting.keys()) settle(key);
      if (kept().length > 0) keep([]);
    },
  };
}
