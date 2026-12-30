// Subagents (`start_subagent`): a coding or task session hands one question to an agent with a context of its own and
// gets on with its work. Each is a `kind: "run"` conversation that the session owns, followed as a background command is
// (`Jobs`): its last message goes into the session's running turn or wakes it, and Stop, waiting and archiving work the
// same. Asked again, it goes on in the same conversation.
import { clientError } from "../client-errors.ts";
import type { ConversationHost, SettledRun } from "../conversations.ts";
import { runHeadlessPi } from "../gooko/headless-run.ts";
import type { GookoHome } from "../home.ts";
import { log } from "../log.ts";
import type { ConversationRow, Store } from "../store.ts";
import type { JobRecord, Jobs } from "./jobs.ts";

/** Longer than most take: it ends one that goes round in circles. */
const LIMIT_MS = 60 * 60_000;
/** At work for one session at a time: each is a process of its own. */
const MAX_AT_WORK = 8;

/** Whether a conversation is a subagent's: a run that a session owns; a routine's belongs to an assistant. */
export function isSubagent(store: Pick<Store, "conversation">, id: string): boolean {
  const row = store.conversation(id);
  return row?.kind === "run" && store.conversation(row.ownerConversation)?.kind === "session";
}

export interface StartSubagent {
  readonly description: string;
  readonly prompt: string;
  /** The job of an earlier question: this one goes to the same subagent. */
  readonly id?: string;
  /** `provider/id`; the bridge has looked it up. Asked again, a subagent keeps the one it has. */
  readonly model?: string;
  readonly thinking?: string;
}

export interface SubagentsDeps {
  readonly home: GookoHome;
  readonly store: Store;
  readonly host: Pick<ConversationHost, "command" | "retire" | "unretire">;
}

export class Subagents {
  readonly #deps: SubagentsDeps;
  readonly #jobs: Jobs;
  /** Those at work, by conversation, and the job each works on. */
  readonly #working = new Map<string, { readonly job: string; readonly settled: (run: Pick<SettledRun, "aborted" | "exited">) => void }>();

  /** The last question of each, until its conversation is put away: the next one waits for that. */
  readonly #turns = new Map<string, Promise<void>>();

  constructor(deps: SubagentsDeps, jobs: Jobs) {
    this.#deps = deps;
    this.#jobs = jobs;
  }

  /** Its turn is over. */
  settled(conversation: string, run: SettledRun): void {
    this.#working.get(conversation)?.settled(run);
  }

  /** Those at work: an update waits for them, as they do not outlive the server the way a command does. */
  inFlight(): string[] {
    return [...this.#turns.keys()].map((id) => this.#deps.store.conversation(id)?.title || id);
  }

  /** Once these are put away, their processes gone. */
  async over(conversations: readonly string[]): Promise<void> {
    await Promise.all(conversations.map((id) => this.#turns.get(id)));
  }

  async start(row: ConversationRow, input: StartSubagent): Promise<{ readonly job: JobRecord; readonly joined: boolean }> {
    const prompt = input.prompt.trim();
    if (!prompt) throw clientError("prompt is empty", "缺少要交代的内容");
    const earlier = input.id ? this.#jobs.find(row, input.id) : undefined;
    if (earlier && !earlier.subagent) throw clientError(`${earlier.id} is a background command, not a subagent`, `${earlier.id} 是后台命令，不是 subagent`);
    const atWork = this.#jobs.list(row).filter((job) => job.state === "running" && job.subagent);
    const live = earlier && atWork.find((job) => job.subagent === earlier.subagent);
    if (live?.subagent) {
      await this.#tell(live.subagent, live.id, prompt);
      return { job: live, joined: true };
    }
    if (atWork.length >= MAX_AT_WORK)
      throw clientError(
        `${MAX_AT_WORK} subagents already work here: wait for one or stop one first`,
        `这里已有 ${MAX_AT_WORK} 个 subagent 在工作，请等一个结束或先停掉一个`,
        "conflict",
      );
    const job = this.#jobs.track(row, {
      description: input.description.trim() || earlier?.description || "",
      command: prompt,
      timeoutMs: LIMIT_MS,
      ...(earlier?.subagent ? { subagent: earlier.subagent } : {}),
    });
    const conversation = job.subagent!;
    const turn = (this.#turns.get(conversation) ?? Promise.resolve())
      .then(() => this.#work(row, job, input))
      // Its answer could not be written: `Jobs` tells that it was lost.
      .catch((error: unknown) => log.error("job", "a subagent failed", { job: job.id, conversation: job.conversationId, error }))
      .finally(() => this.#turns.get(conversation) === turn && this.#turns.delete(conversation));
    this.#turns.set(conversation, turn);
    return { job, joined: false };
  }

  /** Ends its turn. */
  stop(conversation: string): void {
    void this.#deps.host.command(`stop-${crypto.randomUUID()}`, conversation, { type: "abort" }).catch(() => undefined);
  }

  /** More for one that is at work: it reads this in its turn. */
  async #tell(conversation: string, job: string, message: string): Promise<void> {
    const key = `ask-${crypto.randomUUID()}`;
    // Into its own turn only: not that of the question before, which was stopped, nor a new one, cut off as this one ends.
    const meta = { onlyIfRunning: true } as const;
    const own = this.#working.get(conversation)?.job === job;
    const ack = own ? await this.#deps.host.command(key, conversation, { type: "steer", message }, undefined, undefined, false, meta) : undefined;
    if (ack?.t !== "ack" || ack.status === "failed")
      throw clientError(
        "The subagent did not take this: it is just starting or ending. Ask again once you have its answer.",
        "subagent 没收到：它刚开始或正要结束。等它答完再问一次。",
        "conflict",
      );
  }

  async #work(row: ConversationRow, job: JobRecord, input: StartSubagent): Promise<void> {
    const { store, host } = this.#deps;
    if (job.state !== "running") return this.#jobs.finish(job, ""); // stopped while the one before it ended
    const conversation = job.subagent!;
    // Its turn before ended, and it was put away.
    host.unretire(conversation);
    if (store.conversation(conversation)) {
      store.setStatus(conversation, "ready");
      if (input.model) store.setModel(conversation, input.model, input.thinking ?? row.thinking);
    }
    try {
      const outcome = await runHeadlessPi(
        this.#deps,
        {
          runId: conversation,
          commandPrefix: job.id,
          cwd: row.cwd,
          title: job.description,
          userId: row.userId,
          ownerConversation: row.id,
          model: input.model ?? row.model ?? undefined,
          thinking: input.thinking ?? row.thinking ?? undefined,
          message: input.prompt.trim(),
          timeoutMs: LIMIT_MS,
        },
        (id, settled) => {
          this.#working.set(id, { job: job.id, settled });
          return () => void this.#working.delete(id);
        },
      );
      this.#jobs.finish(job, outcome.reply ?? "", outcome.ok ? undefined : (outcome.error ?? "stopped midway"));
    } catch (error) {
      this.#jobs.finish(job, "", error instanceof Error ? error.message : String(error));
    }
  }
}
