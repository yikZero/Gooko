// How Gooko's own extensions reach its server. The process of a conversation's agent (src/agent/worker.ts) connects this
// to its channel; the commands an agent runs cannot reach it.
import { setTimeout as sleep } from "node:timers/promises";

export interface HostChannel {
  ask(method: string, payload: unknown, signal: AbortSignal | undefined): Promise<unknown>;
  /** Whether somebody wrote something that the model is to read at its next step. */
  steered?(): boolean;
  /** A line for the server's log: something of its own that failed and that nobody asked for. */
  log(line: string): void;
}

let channel: HostChannel | undefined;

export function connectHost(to: HostChannel): void {
  channel = to;
}

/**
 * Asks the Gooko server. `undefined` when there is none (an extension loaded on its own). `signal`: the call's own, for
 * one that may wait long (Stop would otherwise wait for the server's answer).
 */
export type HostCall = <T>(method: string, payload: unknown, signal?: AbortSignal) => Promise<T | undefined>;

const LOOK_MS = 200;

/**
 * Asks for something that may take long, until the call is stopped (throws) or `steered`: its person wrote something the
 * model is to read (`undefined`). The server is told either way.
 */
export async function askUntil<T>(
  ask: (signal: AbortSignal) => Promise<T>,
  { signal, steered }: { readonly signal?: AbortSignal | undefined; readonly steered: () => boolean },
): Promise<{ readonly answer: T } | undefined> {
  const stop = new AbortController();
  let settled = false;
  const done = ask(stop.signal).finally(() => {
    settled = true;
  });
  done.catch(() => undefined);
  try {
    while (!settled) {
      if (signal?.aborted) throw new Error("aborted");
      if (steered()) return undefined;
      await Promise.race([done, sleep(LOOK_MS)]);
    }
    return { answer: await done };
  } finally {
    stop.abort();
  }
}

export const host: HostCall = async <T>(method: string, payload: unknown, signal?: AbortSignal) =>
  (await channel?.ask(method, payload ?? null, signal)) as T | undefined;

export const isSteered = (): boolean => channel?.steered?.() ?? false;

export const logToHost = (line: string): void => channel?.log(line);

/** An answer of the server as a tool's result (`json` in gooko-bridge.ts). */
export type JsonWrap = (value: unknown) => { content: { type: "text"; text: string }[]; details: unknown };

/** An answer that names a picture, with the picture itself (`mediaResult` in gooko-bridge.ts). */
export type MediaWrap = (value: unknown) => {
  content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[];
  details: unknown;
};
