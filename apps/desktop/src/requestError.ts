// Why a request failed: the server's kind and words, or the app's own when no answer came.

import type { RequestMethod } from "../../../src/protocol.ts";
import type { ErrorCode, WireError } from "../../../src/shared/error-codes.ts";
import { readsOnly } from "../../../src/shared/methods.ts";
import { t } from "./i18n.ts";

/**
 * Why something failed, as a page keeps it. `unsent`: only for want of a connection and nothing came of it, so it is over
 * once that is back.
 */
export interface Failure {
  readonly error: string;
  readonly unsent?: boolean;
}

export class RequestError extends Error {
  readonly code: ErrorCode;
  readonly unsent: boolean;
  constructor({ code, message }: WireError, unsent = false) {
    super(message);
    this.name = "RequestError";
    this.code = code;
    this.unsent = unsent;
  }
}

export const errorText = (reason: unknown): string => (reason instanceof Error ? reason.message : String(reason));

export const failureOf = (reason: unknown): Failure => ({ error: errorText(reason), unsent: reason instanceof RequestError && reason.unsent });

/** No answer in time. A change may have been made all the same, so its words never say to do it again. */
export const noAnswer = (method: RequestMethod) =>
  new RequestError({ code: "timeout", message: t(readsOnly(method) ? "error.noAnswer" : "error.noAnswerChange") });

/** There was no connection to ask on. */
export const notConnected = () => new RequestError({ code: "unavailable", message: t("error.notConnected") }, true);

/** The connection went before the answer came. A change may have been made all the same; what only reads made none. */
export const cutOff = (method: RequestMethod) =>
  readsOnly(method) ? notConnected() : new RequestError({ code: "unavailable", message: t("error.disconnected") });
