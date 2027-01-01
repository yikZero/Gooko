// What the desktop client asked and has no answer to yet, by key. Each request ends once: with the server's answer, when
// none comes in time, or when the connection goes first. Commands do not end with it: commands.ts.
import type { ClientMessage, RequestMethod, ServerMessage } from "../../../src/protocol.ts";
import { requestFrame } from "../../../src/shared/request-frame.ts";
import type { Exactly, RpcParams, RpcResult } from "../../../src/shared/rpc-contracts.ts";
import { language } from "./i18n.ts";
import { cutOff, noAnswer, notConnected, RequestError } from "./requestError.ts";

type Answer<T extends ServerMessage["t"]> = Extract<ServerMessage, { t: T }>;

export class Answers {
  /** Whether it went out: `false` without a connection. */
  readonly #send: (message: ClientMessage) => Promise<boolean>;
  readonly #requests = new Map<string, { method: RequestMethod; resolve: (result: unknown) => void; reject: (error: Error) => void }>();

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

  response({ key, error, result }: Answer<"response">): void {
    const request = this.#requests.get(key);
    if (error) request?.reject(new RequestError(error));
    else request?.resolve(result);
  }

  /** The connection went. */
  disconnected(): void {
    for (const { method, reject } of [...this.#requests.values()]) reject(cutOff(method));
  }
}
