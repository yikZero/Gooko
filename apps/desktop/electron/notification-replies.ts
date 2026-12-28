// Sends what the person wrote or chose on a notification, over the app's own connection and without a window
// (docs/guardrails/push-and-presence.md, I15). It is kept on disk from the moment it was written until the server
// answers: what does not get through goes in that conversation's input box, also after a crash, and a notification says so.
import { randomUUID } from "node:crypto";
import type { ClientMessage, Command, NotificationReply, ServerMessage } from "../../../src/protocol.ts";
import { requestFrame } from "../../../src/shared/request-frame.ts";
import { textLanguage } from "./main-text.ts";

/** What was written on a notification and the server has not taken. */
export interface UnsentReply {
  readonly key: string;
  readonly conversationId: string;
  readonly text: string;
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
  /** Runs only while it is not on its way: once sent, the hand-off may take minutes, and a lost connection says so. */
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

  const settle = (key: string): Waiting | undefined => {
    const reply = waiting.get(key);
    clearTimeout(reply?.giveUp);
    waiting.delete(key);
    return reply;
  };

  const fail = (key: string, reason?: string): void => {
    const reply = settle(key);
    if (reply) deps.onNotSent(reply.answer, reason);
  };

  const giveUpLater = (key: string, reply: Waiting): void => {
    reply.giveUp ??= setTimeout(() => fail(key), deps.giveUpMs ?? GIVE_UP_MS);
  };

  /** Under one key however often: the server never takes it twice. */
  const attempt = (key: string, reply: Waiting): boolean => {
    const { conversationId } = reply.answer;
    const connection = deps.connection();
    // The read first: it is about what was there before the reply.
    connection?.send(requestFrame(randomUUID(), "conversations.markRead", { id: conversationId }));
    const command = commandOf(reply.answer);
    const sent = connection?.send({ t: "command", key, conversation: conversationId, command, language: textLanguage() }) === true;
    if (sent) {
      clearTimeout(reply.giveUp);
      reply.giveUp = undefined;
    } else giveUpLater(key, reply);
    return sent;
  };

  return {
    deliver(written: NotificationAnswer): void {
      const text = written.text.trim();
      if (!text) return;
      const key = randomUUID();
      const reply: Waiting = { answer: { ...written, text } };
      waiting.set(key, reply);
      if (!written.chosen) keep([...kept(), { key, conversationId: written.conversationId, text }]);
      if (!deps.someoneHere()) fail(key);
      else if (!attempt(key, reply)) deps.connection()?.reconnectNow();
    },
    acked(message: Extract<ServerMessage, { t: "ack" }>): void {
      const reply = waiting.get(message.key);
      if (!reply) return;
      // Restarting: nothing of it was recorded, and it goes again once the server is back.
      if (message.status === "restarting" || message.restarting) giveUpLater(message.key, reply);
      else if (message.status === "failed") fail(message.key, message.error);
      else {
        settle(message.key);
        if (!reply.answer.chosen) keep(kept().filter(({ key }) => key !== message.key));
      }
    },
    connected(on: boolean): void {
      for (const [key, reply] of waiting) {
        if (on) attempt(key, reply);
        else giveUpLater(key, reply);
      }
    },
    /** What is to go in the input boxes: the window has it from here on. */
    takeUnsent(): UnsentReply[] {
      const unsent = kept().filter(({ key }) => !waiting.has(key));
      if (unsent.length > 0) keep(kept().filter(({ key }) => waiting.has(key)));
      return unsent;
    },
    /** This device is no longer that person's. */
    forget(): void {
      for (const key of waiting.keys()) settle(key);
      if (kept().length > 0) keep([]);
    },
  };
}
