// The commands this window sent, until the server answers. One without an answer has not failed: when a connection goes,
// its answer is what is lost as often as the command. Only the server knows, so it is asked again under the same key,
// which it takes once, and until it has said so the command stays on its way (docs/guardrails/waiting-messages.md, I8).
// The iOS app does the same (AppState+Commands.swift).
import type { ClientMessage, Command, ProjectedEntry, ServerMessage } from "../../../src/protocol.ts";
import type { RpcResult } from "../../../src/shared/rpc-contracts.ts";
import type { CommandResult } from "./clientTypes.ts";
import { language, t } from "./i18n.ts";
import { RequestError } from "./requestError.ts";

/** Longer than a restart of the server (three minutes at most); short enough that what goes by itself is still what the
 * person is waiting for. */
const GOES_AGAIN_MS = 5 * 60_000;
/** An old one comes back only after this long without a connection: as the computer wakes, one is a moment away. */
const GRACE_MS = 15_000;
/** The hand-off can take minutes (the agent starting, a compaction first), not forever. */
const ANSWERS_WITHIN_MS = 16 * 60_000;
const ASK_AGAIN_MS = 2000;

/** What a person said means the same some minutes later; a Stop does not, as by then it can end another turn. */
const goesAgain = (command: Command): boolean => command.type !== "abort";

/**
 * The key the same again has to go under, so that the server takes it once; none when it can only be a new send. `lost`:
 * this attempt used the key of an earlier one, which may have arrived though this one never left.
 */
export const keyToRepeat = (result: CommandResult, key: string, lost: boolean): string | undefined =>
  result.status === "unknown" || (lost && result.status === "failed" && result.unsent) ? key : undefined;

interface Waiting {
  readonly conversation: string;
  readonly command: Command;
  readonly sentAt: number;
  readonly resolve: (result: CommandResult) => void;
  timer?: ReturnType<typeof setTimeout>;
}

/** Whether it went out: `false` without a connection. */
type Send = (message: ClientMessage) => Promise<boolean>;
/** Whether the server has the command of this key (`conversations.commands.get`). */
type Received = (conversation: string, key: string) => Promise<RpcResult<"conversations.commands.get">>;

export class Commands {
  readonly #send: Send;
  readonly #received: Received;
  /** In the order they were sent, which is the order they are asked about. */
  readonly #waiting = new Map<string, Waiting>();
  #connected = false;
  #givingUp?: ReturnType<typeof setTimeout>;

  constructor(send: Send, received: Received) {
    this.#send = send;
    this.#received = received;
  }

  /** `sentAt`: of one sent before this window was there, which waits for the connection. */
  send(conversation: string, command: Command, key: string, sentAt?: number): Promise<CommandResult> {
    return new Promise((resolve) => {
      this.#settle(key, { status: "unknown", error: t("error.noAnswer") });
      this.#waiting.set(key, { conversation, command, sentAt: sentAt ?? Date.now(), resolve });
      // Without a connection it is not sent, and that is said at once.
      if (sentAt === undefined) this.#attempt(key, !this.#connected);
      else if (this.#connected) this.#ask(key);
      else this.#giveUpLater();
    });
  }

  ack({ key, status, error, givenBack, dropped }: Extract<ServerMessage, { t: "ack" }>): void {
    const waiting = this.#waiting.get(key);
    if (!waiting) return;
    if (status === "accepted" || status === "duplicate") {
      this.#settle(key, { status, ...(error ? { error } : {}), ...(givenBack ? { givenBack } : {}), ...(dropped?.length ? { dropped } : {}) });
    } else if (status === "restarting" && goesAgain(waiting.command) && !this.#isOld(waiting)) {
      // Still the old server (an update holds it before it restarts), and nothing was recorded.
      clearTimeout(waiting.timer);
      waiting.timer = setTimeout(() => this.#connected && this.#ask(key), ASK_AGAIN_MS);
    } else this.#settle(key, { status: "failed", error: error ?? t("error.generic"), ...(dropped?.length ? { dropped } : {}) });
  }

  /** Stored in the conversation, they arrived, whatever became of their answers. */
  stored(conversation: string, entries: readonly ProjectedEntry[]): void {
    if (this.#waiting.size === 0) return;
    for (const entry of entries) {
      if ((entry.kind !== "user" && entry.kind !== "trigger") || !entry.key) continue;
      if (this.#waiting.get(entry.key)?.conversation === conversation) this.#settle(entry.key, { status: "accepted" });
    }
  }

  connected(): void {
    this.#connected = true;
    clearTimeout(this.#givingUp);
    for (const key of [...this.#waiting.keys()]) this.#ask(key);
  }

  /** `forGood`: no connection comes by itself. */
  disconnected(forGood: boolean): void {
    const wasConnected = this.#connected;
    this.#connected = false;
    for (const [key, { command, timer }] of this.#newestFirst()) {
      clearTimeout(timer);
      if (forGood || !goesAgain(command)) this.#settle(key, { status: "unknown", error: t("error.disconnected") });
    }
    // An attempt to connect that failed says so here too: time goes on from when the connection went.
    if (wasConnected) this.#giveUpLater();
  }

  #settle(key: string, result: CommandResult): void {
    const waiting = this.#waiting.get(key);
    if (!waiting) return;
    this.#waiting.delete(key);
    clearTimeout(waiting.timer);
    waiting.resolve(result);
  }

  /** Each goes back in front of the draft, so the first one sent goes last. */
  #newestFirst = () => [...this.#waiting].reverse();

  #isOld = ({ sentAt }: Waiting): boolean => Date.now() - sentAt >= GOES_AGAIN_MS;

  /** What is old without a connection comes back, with what was sent after it to the same conversation. */
  #giveUpLater(): void {
    clearTimeout(this.#givingUp);
    if (this.#waiting.size === 0) return;
    const oldest = Math.min(...[...this.#waiting.values()].map(({ sentAt }) => sentAt));
    const due = Date.now() + Math.max(GRACE_MS, oldest + GOES_AGAIN_MS - Date.now());
    this.#givingUp = setTimeout(() => {
      // The computer slept meanwhile: it gets its time to connect.
      if (Date.now() < due + GRACE_MS) {
        const old = new Set([...this.#waiting.values()].filter(this.#isOld).map(({ conversation }) => conversation));
        for (const [key, { conversation }] of this.#newestFirst()) {
          if (old.has(conversation)) this.#settle(key, { status: "unknown", error: t("error.disconnected") });
        }
      }
      this.#giveUpLater();
    }, due - Date.now());
  }

  #ask(key: string): void {
    const waiting = this.#waiting.get(key);
    if (!waiting) return;
    // Too old to go by itself: only asked about.
    if (this.#isOld(waiting)) void this.#askWhetherItCame(key, waiting);
    else this.#attempt(key, false);
  }

  #attempt(key: string, orFail: boolean): void {
    const waiting = this.#waiting.get(key);
    if (!waiting) return;
    const { conversation, command } = waiting;
    clearTimeout(waiting.timer);
    const timer = setTimeout(() => this.#settle(key, { status: "unknown", error: t("error.noAnswer") }), ANSWERS_WITHIN_MS);
    waiting.timer = timer;
    // Else this connection is gone, which is not known here yet: it waits for the next.
    const notOut = () =>
      orFail && this.#waiting.get(key)?.timer === timer && this.#settle(key, { status: "failed", error: t("error.notConnected"), unsent: true });
    void this.#send({ t: "command", key, conversation, command, language: language() }).then((sent) => !sent && notOut(), notOut);
  }

  async #askWhetherItCame(key: string, waiting: Waiting): Promise<void> {
    const settle = (result: CommandResult) => this.#waiting.get(key) === waiting && this.#settle(key, result);
    try {
      const { received, givenBack, error } = await this.#received(waiting.conversation, key);
      settle(received ? { status: "duplicate", ...(givenBack ? { givenBack } : {}) } : { status: "failed", error: error ?? t("error.notSentInTime") });
    } catch (reason) {
      const code = reason instanceof RequestError ? reason.code : undefined;
      if (code === "unavailable") return; // Asked with the next connection.
      settle({ status: "unknown", error: t("error.noAnswer") });
    }
  }
}
