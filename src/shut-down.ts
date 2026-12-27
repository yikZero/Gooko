// The one order a server ends in, for the process (src/main.ts) and for every test that runs a whole Gooko. Each part's
// end is final: when it is back, nothing of that part still runs that could touch the store, which closes last.
import type { ConversationHost } from "./conversations.ts";
import type { Gooko } from "./gooko.ts";
import type { RunningServer } from "./server.ts";
import type { Store } from "./store.ts";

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
