import { setTimeout as sleep } from "node:timers/promises";

/** What `check` finds, asked every `every` ms until it finds something or `ms` pass. */
export async function until<T>(check: () => Promise<T | false | undefined>, ms: number, every = 200): Promise<T | undefined> {
  const deadline = Date.now() + ms;
  for (;;) {
    const found = await check();
    if (found !== undefined && found !== false) return found as T;
    if (Date.now() > deadline) return undefined;
    await sleep(every);
  }
}
