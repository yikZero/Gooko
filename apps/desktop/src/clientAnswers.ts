// What the desktop client sent and has no answer to yet: requests and commands, by key. Each ends once: with the
// server's answer, when none comes in time, or when the connection goes first.
import type { ClientMessage, Command, RequestMethod, ServerMessage } from "../../../src/protocol.ts";
import { requestFrame } from "../../../src/shared/request-frame.ts";
import type { Exactly, RpcParams, RpcResult } from "../../../src/shared/rpc-contracts.ts";
import type { Attempt } from "./commandRetry.ts";
import { language, t } from "./i18n.ts";
import { cutOff, noAnswer, notConnected, RequestError } from "./requestError.ts";

type Answer<T extends ServerMessage["t"]> = Extract<ServerMessage, { t: T }>;

export class Answers {
  /** Whether it went out: `false` without a connection. */
  readonly #send: (message: ClientMessage) => Promise<boolean>;
  readonly #requests = new Map<string, { method: RequestMethod; resolve: (result: unknown) => void; reject: (error: Error) => void }>();
  readonly #commands = new Map<string, (result: Attempt) => void>();

  constructor(send: (message: ClientMessage) => Promise<boolean>) {
    this.#send = send;
  }

  request<M extends RequestMethod, P extends RpcParams<M>>(method: M, params: Exactly<M, P>, key: string, timeoutMs: number): Promise<RpcResult<M>> {
    return new Promise<RpcResult<M>>((resolve, reject) => {
      const timer = setTimeout(() => entry.reject(noAnswer(method)), timeoutMs);
      const done = () => {
        clearTimeout(timer);
        if (this.#requests.get(key) === entry) this.#requests.delete(key);
      };
      const entry = {
        method,
        resolve: (result: unknown) => {
          done();
          resolve(result as RpcResult<M>);
        },
        reject: (error: Error) => {
          done();
          reject(error);
        },
      };
      this.#requests.get(key)?.reject(noAnswer(method));
      this.#requests.set(key, entry);
      void this.#send(requestFrame(key, method, params, language()))
        .then((sent) => !sent && entry.reject(notConnected()))
        .catch(() => entry.reject(notConnected()));
    });
  }

  command(conversation: string, command: Command, key: string): Promise<Attempt> {
    return new Promise((resolve) => {
      // The hand-off can take minutes (Pi resuming, compacting first), not forever.
      const timer = setTimeout(() => done({ status: "unknown", error: t("error.noAnswer") }), 16 * 60_000);
      const done = (result: Attempt) => {
        clearTimeout(timer);
        if (this.#commands.get(key) === done) this.#commands.delete(key);
        resolve(result);
      };
      this.#commands.get(key)?.({ status: "unknown", error: t("error.noAnswer") });
      this.#commands.set(key, done);
      void this.#send({ t: "command", key, conversation, command, language: language() })
        .then((sent) => !sent && done({ status: "unsent", error: t("error.notConnected") }))
        .catch(() => done({ status: "unsent", error: t("error.notConnected") }));
    });
  }

  response({ key, error, result }: Answer<"response">): void {
    const request = this.#requests.get(key);
    if (error) request?.reject(new RequestError(error));
    else request?.resolve(result);
  }

  ack({ key, status, error, dropped }: Answer<"ack">): void {
    this.#commands.get(key)?.(
      status === "failed" ? { status, error: error ?? t("error.generic") } : { status, ...(error ? { error } : {}), ...(dropped?.length ? { dropped } : {}) },
    );
  }

  /** The connection went. A command that was sent may or may not have arrived. */
  disconnected(): void {
    for (const { method, reject } of [...this.#requests.values()]) reject(cutOff(method));
    for (const done of [...this.#commands.values()]) done({ status: "unknown", error: t("error.disconnected") });
  }
}
