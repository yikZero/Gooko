// Errors a person reads in the app carry English and Simplified Chinese; the server answers in the language the client
// asked for (`language` in hello, commands and requests). The English is the error's message, so the model and the
// logs read English. Anything else thrown (Git, the OS, a provider) passes through as it is.

import { randomBytes } from "node:crypto";
import { type ClientLanguage, clientLanguage, isLocalText, type LocalText, localizer, pick } from "./local-text.ts";
import { log } from "./log.ts";
import type { ErrorCode, WireError } from "./shared/error-codes.ts";

export { type ClientLanguage, clientLanguage, isLocalText, type LocalText, localizer, pick };

export class ClientError extends Error {
  readonly text: LocalText;
  readonly code: ErrorCode;
  constructor(en: string, zh: string, code: ErrorCode = "failed", hint?: string, options?: ErrorOptions) {
    super(hint ? `${en}. ${hint}` : en, options);
    this.name = "ClientError";
    this.text = { en, zh };
    this.code = code;
  }
}

/**
 * An error to show a person: English, then Simplified Chinese; the code where an app or a person acts on it. `hint` is for
 * the model alone, which reads the error's message: what to call next. An app never shows it.
 */
export const clientError = (en: string, zh: string, code?: ErrorCode, hint?: string): ClientError => new ClientError(en, zh, code, hint);

/** Words for a person around an error nobody foresaw, which `answerError` then has in the log. */
export const clientFailure = (cause: unknown, en: string, zh: string): ClientError => new ClientError(en, zh, "failed", undefined, { cause });

/** The most ids an error lists. */
const FEW = 12;

/**
 * The hint of an error about a wrong id: the right ones with their names when they are few enough to read, else the tool
 * that lists them (`lookUp`, a sentence).
 */
export function idHint(known: readonly { readonly id: string; readonly name: string }[], lookUp = ""): string {
  if (known.length === 0) return "There are none.";
  const shown = known.slice(0, FEW).map(({ id, name }) => (name === id ? id : `${id} (${name})`));
  const more = known.length > FEW ? ` and ${known.length - FEW} more. ${lookUp}` : ".";
  return `There are: ${shown.join(", ")}${more}`.trimEnd();
}

/** A request that is wrong in itself: a mistake in an app, not something a person did, so English does for both. */
export const invalidParams = (message: string): ClientError => new ClientError(message, message, "invalid_params");

const NO_SIGN_IN: LocalText = {
  en: "No account is connected for this model. Connect one on the computer in Settings → Models & providers, or switch models.",
  zh: "当前模型还没连接账号。在电脑的「设置 → 模型与服务商」里连接，或换个模型",
};

/** Accounts are the owner's to connect. */
const NO_SIGN_IN_MEMBER: LocalText = {
  en: "No account is connected for this model. Ask your admin to connect one, or switch models.",
  zh: "当前模型还没连接账号。请管理员连接，或换个模型",
};

/** Pi has no account to answer with. */
const lacksSignIn = (error: unknown): boolean =>
  error instanceof Error && /^([a-z_]+: )?No (API key found for|models? (available|selected)\b)/.test(error.message);

export function errorCode(error: unknown): ErrorCode {
  if (error instanceof ClientError) return error.code;
  return lacksSignIn(error) ? "not_configured" : "failed";
}

/** The text of an error for a client in `language`. */
export function errorText(error: unknown, language: ClientLanguage | undefined, owner = true): string {
  if (error instanceof ClientError) return pick(error.text, language);
  // Pi's own answer names its terminal commands and files.
  if (lacksSignIn(error)) return pick(owner ? NO_SIGN_IN : NO_SIGN_IN_MEMBER, language);
  return error instanceof Error ? error.message : String(error);
}

export interface Asked {
  readonly language: ClientLanguage | undefined;
  readonly owner?: boolean;
  /** What was asked for: the method of a request, the kind of a command. */
  readonly what: string;
  readonly user?: string;
  readonly conversation?: string;
  /** Said in place of the error's own words. */
  readonly as?: string;
}

/**
 * What an app that asked for something is told of an error. One that nobody foresaw also goes into the log, under a
 * number that the app shows with it: a search of the log for the number finds what happened.
 */
export function answerError(error: unknown, { language, owner = true, as, ...asked }: Asked): WireError {
  const answer = { ...wireError(error, language, owner), ...(as ? { message: as } : {}) };
  if ((error instanceof ClientError && error.cause === undefined) || lacksSignIn(error)) return answer;
  const ref = randomBytes(3).toString("hex");
  log.error("request", "failed", { ref, ...asked, error });
  return { ...answer, message: `${answer.message}${pick({ en: ` (error ${ref})`, zh: `（错误编号 ${ref}）` }, language)}` };
}

/** An error for an app: its kind, and its text in `language`. */
export const wireError = (error: unknown, language: ClientLanguage | undefined, owner = true): WireError => ({
  code: errorCode(error),
  message: errorText(error, language, owner),
});
