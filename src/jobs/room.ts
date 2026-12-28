// Room for one more build or test run on this computer. What brings a computer down is not how many conversations are
// open but how many of these run at the same time, whoever they belong to. So such a command waits while the computer is
// overloaded and other work of Gooko's runs, which is `make -l`'s rule: with nothing else running it starts whatever
// the load, or load from elsewhere would hold everything back. Memory only: nothing waits across a restart.
//
// The bash and start_job tools ask before they start one (extensions/command-room.ts).
import { setTimeout as sleep } from "node:timers/promises";
import type { ConversationHost } from "../conversations.ts";
import { hostOverloaded } from "../host-load.ts";
import { type ClientLanguage, say } from "../local-text.ts";
import type { ConversationRow } from "../store.ts";
import type { Jobs } from "./jobs.ts";

/** After this long it starts anyway: work that is slow is better than work that never comes. */
const MAX_WAIT_MS = 10 * 60_000;
/** Between two that waited: a new command shows in the load average only after a while. */
const APART_MS = 30_000;
const LOOK_MS = 5_000;

export interface RoomDeps {
  readonly overloaded: () => Promise<boolean>;
  /** Whether other work runs than that of this conversation's turn and of those that wait here themselves. */
  readonly othersWork: (conversationId: string, waiting: ReadonlySet<string>) => boolean;
  /** Whether the wait is to end: the turn is over, or Gooko restarts. */
  readonly over: (conversationId: string) => boolean;
  readonly maxWaitMs?: number;
  readonly apartMs?: number;
  readonly lookMs?: number;
}

export class CommandRoom {
  readonly #deps: RoomDeps;
  /** Oldest first: only the first may start. */
  readonly #waiting: { readonly conversationId: string }[] = [];
  /** The last one that started after a wait. */
  #last?: { readonly conversationId: string; readonly at: number };

  constructor(deps: RoomDeps) {
    this.#deps = deps;
  }

  /** Whether a command of this conversation may start now, without waiting. */
  async free(conversationId: string): Promise<boolean> {
    return this.#waiting.length === 0 && this.#roomFor(conversationId);
  }

  /** Waits until a command of this conversation may start, or `signal`. */
  async wait(conversationId: string, signal: AbortSignal): Promise<void> {
    const until = Date.now() + (this.#deps.maxWaitMs ?? MAX_WAIT_MS);
    const mine = { conversationId };
    this.#waiting.push(mine);
    try {
      while (!signal.aborted && !this.#deps.over(conversationId) && Date.now() < until) {
        if (this.#waiting[0] === mine && (await this.#roomFor(conversationId))) break;
        await sleep(this.#deps.lookMs ?? LOOK_MS, undefined, { signal, ref: false }).catch(() => undefined);
      }
      if (!signal.aborted) this.#last = { conversationId, at: Date.now() };
    } finally {
      this.#waiting.splice(this.#waiting.indexOf(mine), 1);
    }
  }

  async #roomFor(conversationId: string): Promise<boolean> {
    const waiting = new Set(this.#waiting.map((one) => one.conversationId));
    if (!this.#deps.othersWork(conversationId, waiting)) return true;
    // A conversation's own command before this one is over, or a background one, which shows in the load soon enough.
    const last = this.#last;
    if (last && last.conversationId !== conversationId && Date.now() - last.at < (this.#deps.apartMs ?? APART_MS)) return false;
    return !(await this.#deps.overloaded());
  }
}

/** The room on this computer: what else runs is another conversation's turn or a background command. */
export function roomOnHost(host: Pick<ConversationHost, "othersRun">, jobs: Pick<Jobs, "atWork" | "waitOver">, maxLoadPerCore?: number): CommandRoom {
  return new CommandRoom({
    overloaded: () => hostOverloaded(maxLoadPerCore),
    othersWork: (id, waiting) => jobs.atWork() || host.othersRun(id, waiting),
    over: (id) => jobs.waitOver(id),
  });
}

/** The bridge's `command_room`: `{}` when the command may start, else what to show its person; with `wait`, answered once it may. */
export async function handleRoomDialog(
  room: CommandRoom,
  row: ConversationRow,
  input: Record<string, unknown>,
  language: ClientLanguage | undefined,
  signal: AbortSignal,
) {
  if (input.wait === true) {
    await room.wait(row.id, signal);
    return {};
  }
  if (await room.free(row.id)) return {};
  return { held: say(language, "Waiting for other work: the computer is overloaded", "电脑负载过高，等待其他任务") };
}
