// The messages sent from this window that the server has not answered for, whichever conversation is open by then. One
// leaves its composer as it is sent and is kept here, on disk, until the server has it; only when it does not get there
// is it in the draft again. The draft never holds a message that is on its way: it would show in the composer, and be
// sent again, as soon as the conversation is opened anew. iOS: Outbox.swift and AppState+Commands.swift.
import type { Command, FileObject, MessageQuote } from "../../../src/protocol.ts";
import type { GookoClient } from "./client.ts";
import { type CommandResult, isUnpaired } from "./clientTypes.ts";
import { keyToRepeat } from "./commands.ts";
import { type DraftStore, draftStore, type StorageLike } from "./drafts.ts";
import { t } from "./i18n.ts";
import type { SendingMessage } from "./views/conversation/sendingEcho.ts";

type Sender = Pick<GookoClient, "status" | "onChange" | "command" | "received" | "uploadLimits">;

export interface OutgoingMessage {
  readonly conversation: string;
  readonly how: "prompt" | "steer" | "follow_up";
  /** Where it shows meanwhile (`SendingMessage.mode`). */
  readonly mode: NonNullable<SendingMessage["mode"]>;
  readonly text: string;
  readonly files?: readonly FileObject[];
  readonly quote?: MessageQuote;
  /** The quick replies it answers (`Dock.next`). */
  readonly next?: string;
  /** It was written in the composer: nowhere else once it left, so kept on disk and put back when it does not arrive. */
  readonly written?: true;
}

interface Kept extends OutgoingMessage {
  readonly key: string;
  readonly sentAt: number;
}

/** Why the last message to a conversation is not there. `unknown`: it may be. */
export type NotSent = { readonly status: "failed" | "unknown"; readonly error: string; readonly unsent?: boolean };

const STORAGE_KEY = "gooko.outbox.v1";

const signature = ({ text, files = [], quote }: Pick<OutgoingMessage, "text" | "files" | "quote">) =>
  [text, ...files.map((file) => `${file.id}:${file.name}`), ...(quote ? [quote.text] : [])].join("\0");

type Drafts = Pick<DraftStore, "returnUnsent" | "clearSubmitted" | "getText" | "getAttachments" | "getQuote">;

const commandOf = ({ how, text, files, quote, next }: OutgoingMessage): Command => ({
  type: how,
  message: text,
  ...(files?.length ? { fileIds: files.map(({ id, name }) => ({ id, name })) } : {}),
  ...(quote ? { quote } : {}),
  ...(next && how === "prompt" ? { next } : {}),
});

const isKept = (value: unknown): value is Kept => {
  const kept = value as Partial<Kept> | undefined;
  return [kept?.key, kept?.conversation, kept?.how, kept?.text].every((field) => typeof field === "string") && typeof kept?.sentAt === "number";
};

export class MessageSends {
  readonly #drafts: Drafts;
  readonly #storage: StorageLike | undefined;
  #kept: readonly Kept[];
  #sending: readonly SendingMessage[] = [];
  readonly #notSent = new Map<string, NotSent>();
  /** The last one whose answer never came, per conversation: the same again goes under its key. */
  readonly #lost = new Map<string, { readonly signature: string; readonly key: string; readonly written?: true }>();
  readonly #inFlight = new Map<string, { readonly signature: string; readonly result: Promise<boolean> }>();
  /** Those this window sees to already. */
  readonly #active = new Set<string>();
  readonly #listeners = new Set<() => void>();

  constructor(drafts: Drafts, storage?: StorageLike) {
    this.#drafts = drafts;
    this.#storage = storage;
    this.#kept = this.#read();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
  sending = (): readonly SendingMessage[] => this.#sending;
  notSent = (conversation: string): NotSent | undefined => this.#notSent.get(conversation);

  /** True once the server has it. When this returns it is kept, so the composer can let go of it. */
  send(client: Sender, message: OutgoingMessage): Promise<boolean> {
    const { conversation } = message;
    const said = signature(message);
    // The same button pressed twice.
    const before = this.#inFlight.get(conversation);
    if (!message.written && before?.signature === said) return before.result;
    const lost = this.#lost.get(conversation);
    const kept = { ...message, key: lost?.signature === said ? lost.key : crypto.randomUUID(), sentAt: Date.now() };
    if (message.written) this.#keep([...this.#kept, kept]);
    const result = this.#send(client, kept, true).finally(() => this.#inFlight.get(conversation)?.result === result && this.#inFlight.delete(conversation));
    this.#inFlight.set(conversation, { signature: said, result });
    return result;
  }

  /** Sends what the window before this one left, and follows the connection. */
  start(client: Sender): () => void {
    // Kept for a server this window is not paired with any more.
    if (isUnpaired(client.status)) this.clear();
    for (const message of this.#kept) if (!this.#active.has(message.key)) void this.#send(client, message, false);
    let status = client.status;
    return client.onChange(() => {
      if (client.status === status) return;
      status = client.status;
      // That there was no connection is over.
      if (status === "connected") {
        for (const [conversation, { unsent }] of this.#notSent) if (unsent) this.#notSent.delete(conversation);
        for (const conversation of this.#lost.keys()) void this.#askWhatCame(client, conversation);
      }
      // A "/" command is not drawn as it is sent; now that it takes longer, it must not seem gone.
      if (status !== "connected") for (const message of this.#kept) this.#draw(message);
      this.#tell();
    });
  }

  /** What is drawn beside the messages: the answers to a card. */
  show(message: SendingMessage): () => void {
    this.#sending = [...this.#sending, message];
    this.#tell();
    return () => this.#hide(message.key);
  }

  forgetNotSent(conversation: string): void {
    if (this.#notSent.delete(conversation)) this.#tell();
  }

  /** On unpair: none of it is for the next server. */
  clear(): void {
    this.#keep([]);
    this.#sending = [];
    this.#notSent.clear();
    this.#lost.clear();
    this.#inFlight.clear();
    this.#tell();
  }

  async #send(client: Sender, message: Kept, isNew: boolean): Promise<boolean> {
    const { key, conversation } = message;
    this.#active.add(key);
    this.#notSent.delete(conversation);
    // A "/" command may never become a message.
    if (!isNew || !message.text.startsWith("/")) this.#draw(message);
    this.#tell();
    const result = await client.command(conversation, commandOf(message), key, isNew ? undefined : message.sentAt);
    this.#active.delete(key);
    // Let go of meanwhile (`clear`).
    if (message.written && !this.#kept.some((kept) => kept.key === key)) return false;
    this.#settle(client, message, result);
    return result.status === "accepted" || result.status === "duplicate";
  }

  #settle(client: Sender, message: Kept, result: CommandResult): void {
    const { key, conversation } = message;
    const lost = this.#lost.get(conversation);
    this.#lost.delete(conversation);
    if (result.status === "failed" || result.status === "unknown") {
      // In the draft before it is let go of here: an app that quits in this moment must still have it.
      if (message.written) this.#drafts.returnUnsent(conversation, message, client.uploadLimits.maxFiles);
      const again = keyToRepeat(result, key, lost?.key === key);
      if (again !== undefined) this.#lost.set(conversation, { signature: signature(message), key: again, ...(message.written ? { written: true } : {}) });
      // In doubt as long as its key is: also when tried again without a connection.
      this.#notSent.set(conversation, {
        status: again === undefined ? result.status : "unknown",
        error: result.error,
        ...(again === undefined && result.status === "failed" && result.unsent ? { unsent: true } : {}),
      });
    }
    if (message.written) this.#keep(this.#kept.filter((kept) => kept.key !== key));
    this.#hide(key);
    // Connected again before it was given back.
    if (client.status === "connected") void this.#askWhatCame(client, conversation);
  }

  /** The conversation shows these now: one that came back in doubt may be among them. */
  stored(conversation: string, arrived: (key: string) => boolean): void {
    const lost = this.#lost.get(conversation);
    // On its way again, it is that attempt's to say, and the draft is the next message.
    if (lost && !this.#active.has(lost.key) && arrived(lost.key)) this.#didArrive(conversation);
  }

  /** One that came back in doubt: the server knows, also where the conversation is not open or does not show it. */
  async #askWhatCame(client: Sender, conversation: string): Promise<void> {
    const lost = this.#lost.get(conversation);
    if (!lost || this.#active.has(lost.key)) return;
    // Without an answer it stays in doubt until the next connection.
    const outcome = await client.received(conversation, lost.key).catch(() => undefined);
    // Sent again meanwhile, it is that attempt's to say.
    if (!outcome || this.#lost.get(conversation) !== lost || this.#active.has(lost.key)) return;
    if (outcome.received) return this.#didArrive(conversation);
    this.#lost.delete(conversation);
    if (this.#notSent.get(conversation)?.status !== "unknown") return;
    this.#notSent.set(conversation, { status: "failed", error: outcome.error ?? t("error.notSentInTime") });
    this.#tell();
  }

  /** It arrived after all. Its words leave the composer while they are what was put back, files and quote too; what a
   * person changed since, or what came back with others, is theirs. */
  #didArrive(conversation: string): void {
    const lost = this.#lost.get(conversation);
    this.#lost.delete(conversation);
    const items = this.#drafts.getAttachments(conversation);
    const files = items.flatMap((item) => (item.status === "ready" && item.uploaded ? [item.uploaded] : []));
    const draft = signature({ text: this.#drafts.getText(conversation), files, quote: this.#drafts.getQuote(conversation) });
    if (lost?.written && files.length === items.length && draft === lost.signature) {
      this.#drafts.clearSubmitted(conversation, new Set(items.map(({ id }) => id)));
    }
    if (this.#notSent.get(conversation)?.status === "unknown") this.forgetNotSent(conversation);
  }

  #shows = (key: string) => this.#sending.some((item) => item.key === key);

  #draw({ key, conversation, mode, text, files, quote }: Kept): void {
    if (this.#shows(key)) return;
    this.#sending = [...this.#sending, { key, conversation, mode, text, ...(files?.length ? { files } : {}), ...(quote ? { quote } : {}), ownWords: true }];
  }

  #hide(key: string): void {
    this.#sending = this.#sending.filter((item) => item.key !== key);
    this.#tell();
  }

  #tell(): void {
    for (const listener of this.#listeners) listener();
  }

  #read(): readonly Kept[] {
    try {
      const raw: unknown = JSON.parse(this.#storage?.getItem(STORAGE_KEY) ?? "[]");
      return Array.isArray(raw) ? raw.filter(isKept) : [];
    } catch {
      return [];
    }
  }

  #keep(messages: readonly Kept[]): void {
    this.#kept = messages;
    try {
      if (messages.length === 0) this.#storage?.removeItem(STORAGE_KEY);
      else this.#storage?.setItem(STORAGE_KEY, JSON.stringify(messages));
    } catch {
      // No room on disk: it is still here in memory.
    }
  }
}

export const messageSends = new MessageSends(draftStore, typeof localStorage === "undefined" ? undefined : localStorage);
