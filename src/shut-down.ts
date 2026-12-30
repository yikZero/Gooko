// The one order a server ends in, for the process (src/main.ts) and for every test that runs a whole Gooko. Each part's
// end is final: when it is back, nothing of that part still runs that could touch the store, which closes last.
import type { ConversationHost } from "./conversations.ts";
import type { Gooko } from "./gooko.ts";
import { log } from "./log.ts";
import type { RunningServer } from "./server.ts";
import type { Store } from "./store.ts";

/**
 * What ends the process, from here on: a signal, or an error that nothing caught. After such an error nobody knows what
 * was left half done, so the service manager is to start a new server; the turns of everybody else are let finish first.
 * `stop` gets `withinMs`, and is told whether an error is why. A rejection that nothing caught ends nothing: it is of the one thing that was awaited.
 */
export function endInOrder(stop: (byError: boolean) => Promise<void>, withinMs: number): void {
  let isEnding = false;
  const end = async (code: 0 | 1) => {
    if (isEnding) return;
    isEnding = true;
    setTimeout(() => process.exit(1), withinMs);
    await stop(code === 1).catch((error: unknown) => {
      log.error("server", "did not end in order", { error });
      code = 1;
    });
    process.exit(code);
  };
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      log.info("server", "draining", { signal });
      void end(0);
    });
  }
  process.on("uncaughtException", (error) => {
    log.error("server", "uncaught exception, draining to start anew", { error });
    void end(1);
  });
  process.on("unhandledRejection", (reason) => log.error("server", "unhandled rejection", { error: reason }));
}

/** Setups and scheduled tasks get this much of the time. */
const SETUP_MS = 15_000;
/** Running turns get at least this, however long the setups took. */
const TURNS_MIN_MS = 10_000;

/**
 * Refuses new commands, lets running turns settle and be stored (`withinMs` in all, then each agent's stop grace), and
 * ends what works for the conversations. (Closing an agent's stdin alone would abort its turn.) Clients stay connected
 * and see the turns finish.
 */
export async function drain({ host, gooko }: { readonly host: ConversationHost; readonly gooko: Gooko }, withinMs: number): Promise<void> {
  const deadline = Date.now() + withinMs;
  host.beginDrain();
  await gooko.stop(SETUP_MS);
  await host.drainAll(Math.max(TURNS_MIN_MS, deadline - Date.now()));
  await gooko.dispose();
}

/** `drain`, then closes every connection and the store. */
export async function shutDown(
  { server, store, ...parts }: { readonly host: ConversationHost; readonly gooko: Gooko; readonly server?: RunningServer; readonly store: Store },
  withinMs: number,
): Promise<void> {
  await drain(parts, withinMs);
  await server?.close();
  store.close();
}
