// Room for the conversations' processes (`HostOptions.maxProcesses`), one number for everybody on this computer. At the
// limit the least recently used idle one is stopped; while all are at work, whoever needs one more waits here instead of
// being refused: conversations with a message of their person's first, then the rest, each oldest first. The host says
// when something may have changed (`wake`); a timer guards against a path that forgets to.

import { totalmem } from "node:os";
import type { LocalText } from "./client-errors.ts";
import { REFUSALS } from "./command-refusals.ts";
import { isReclaimable, type Runtime, reclaimOrder } from "./conversation-runtime.ts";
import type { ConversationRow } from "./store.ts";

/** What no work but a person's own message may take: however much is handed out, everybody can still write. */
const KEPT_FOR_PEOPLE = 2;
const LOOK_MS = 5_000;

/**
 * One for each GB of memory, at least 8: a conversation's process takes up to half a GB, and the other half of the memory is
 * for the system and what conversations run (builds and tests wait by themselves: src/jobs/room.ts).
 */
export const defaultMaxProcesses = (memory = Math.min(totalmem(), process.constrainedMemory() || Number.POSITIVE_INFINITY)): number =>
  Math.max(8, Math.round(memory / 2 ** 30));

export interface ProcessRoomDeps {
  readonly limit: number;
  readonly runtimes: ReadonlyMap<string, Runtime>;
  readonly conversation: (id: string) => Pick<ConversationRow, "status" | "error"> | undefined;
  /** Whether a background command is sure to wake it: its process goes last. */
  readonly awaitsJob: (id: string) => boolean;
  /** Stops an idle conversation's process; false when it is at work after all. */
  readonly reclaim: (id: string) => Promise<boolean>;
  /** A conversation began to wait (`awaitingRoom`), or does no more. */
  readonly waitChanged: (runtime: Runtime) => void;
}

export class ProcessRoom {
  readonly #deps: ProcessRoomDeps;
  /** Conversations with a process, or let in for one that is about to start. */
  readonly #admitted = new Set<string>();
  readonly #line: { readonly runtime: Runtime; wake: () => void }[] = [];

  constructor(deps: ProcessRoomDeps) {
    this.#deps = deps;
  }

  holds(id: string): boolean {
    return this.#admitted.has(id);
  }

  /** Its process ended, or did not start. */
  leave(id: string): void {
    if (this.#admitted.delete(id)) this.wake();
  }

  /** Whose turn it is; one whose folder is still being set up holds nobody up. */
  #next() {
    const ready = this.#line.filter(({ runtime }) => this.#deps.conversation(runtime.id)?.status !== "preparing");
    return ready.find(({ runtime }) => runtime.handoff.holdsOwn) ?? ready[0];
  }

  /** Lets it in if there is room, or could be: true when it is worth another look. */
  async #enter({ id, handoff }: Runtime): Promise<boolean> {
    const { limit, runtimes, awaitsJob, reclaim } = this.#deps;
    const alive = [...this.#admitted].flatMap((one): [string, Runtime][] => {
      const runtime = runtimes.get(one);
      return runtime && !runtime.closing ? [[one, runtime]] : [];
    });
    const atWork = alive.filter(([, runtime]) => !isReclaimable(runtime)).length;
    if (atWork >= (handoff.holdsOwn ? limit : Math.max(1, limit - KEPT_FOR_PEOPLE))) return false;
    if (alive.length < limit) {
      this.#admitted.add(id);
      return true;
    }
    for (const idle of reclaimOrder(alive, awaitsJob)) if (await reclaim(idle)) return true;
    return false;
  }

  /**
   * Waits until its folder is there (a finished session taken up again, src/sessions/revive.ts) and there is room for its
   * process. Meanwhile what is sent to it is answered at once and shown waiting (`awaitingRoom`). `gaveUp` says why it
   * stops waiting (Stop, archiving, a restart, the person disabled), which is returned, as is a folder that failed.
   */
  async take(runtime: Runtime, gaveUp: () => LocalText | undefined): Promise<LocalText | undefined> {
    const { conversation, waitChanged } = this.#deps;
    const waiter = { runtime, wake: () => {} };
    this.#line.push(waiter);
    let wasPreparing: boolean | undefined;
    try {
      for (;;) {
        // Before it looks: what changes while it does is not missed.
        const woken = Promise.withResolvers<void>();
        waiter.wake = woken.resolve;
        // First: once let in it goes on (`#ensure`), or the room it was given is never given back.
        if (this.holds(runtime.id)) return undefined;
        const why = gaveUp();
        if (why) return why;
        const row = conversation(runtime.id);
        if (row?.status === "failed") return REFUSALS.setupFailed(row.error ?? "");
        const isNext = this.#next() === waiter;
        if (isNext && (await this.#enter(runtime))) continue;
        // One behind another that is just being let in does not wait yet.
        const preparing = row?.status === "preparing";
        if (preparing !== wasPreparing && (isNext || preparing || this.#next()?.runtime.awaitingRoom)) {
          wasPreparing = preparing; // shown as being set up until then, not as queued
          runtime.awaitingRoom = true;
          runtime.handoff.holdAll();
          waitChanged(runtime);
          this.wake();
        }
        const timer = setTimeout(woken.resolve, LOOK_MS);
        timer.unref();
        await woken.promise;
        clearTimeout(timer);
      }
    } finally {
      this.#line.splice(this.#line.indexOf(waiter), 1);
      if (runtime.awaitingRoom && !this.#line.some((other) => other.runtime === runtime)) {
        runtime.awaitingRoom = false;
        waitChanged(runtime);
      }
      this.wake();
    }
  }

  /** There may be room, or a wait may be over: those that wait look again. */
  wake(): void {
    for (const waiter of [...this.#line]) waiter.wake();
  }
}
