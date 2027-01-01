// What the agent says of the turn it is in: Durable's `pi.live`, as far as it is drawn, and where its own run is. The one
// place that reads `pi.live` for the apps (test/e2e/turn-scenes.test.ts runs every kind of turn through it: an upgrade that
// changes the document fails there).
import { diffRevisions, type Op } from "@earendil-works/chord/delta";
import type { ToolCall } from "@earendil-works/pi-ai";
import { type Harness, LiveDoc, type LiveState } from "@earendil-works/pi-durable";
import type { AgentBlock, AgentCall, AgentLive } from "../shared/live-turn.ts";
import { stepBeingWritten, type ToolStep } from "../shared/tool-step.ts";
import { type Core, ctx } from "./core.ts";
import type { Turn } from "./phase.ts";
import type { Run } from "./run.ts";

/** What a running tool says beside its output (`ToolExecutionApi.details`). */
export interface StepSaid {
  readonly tail?: string;
  readonly waitsForRoom?: true;
}

export class LiveSource {
  readonly #core: Core;
  readonly #turn: Turn;
  #live: LiveState = {};
  #told: AgentLive = {};
  #run: Run | undefined;
  #runs = 0;
  #due = false;
  /** How often it was told. */
  said = 0;
  /** Why the conversation is being compacted, while it is: ours, not Durable's (docs/pi-reuse.md). */
  #organizing: string | undefined;
  /** What failed before the try that goes on. */
  #retry: AgentLive["retry"];
  #writes: { readonly id: string; readonly begun: number; readonly step: ToolStep | undefined } | undefined;

  constructor(core: Core, turn: Turn) {
    this.#core = core;
    this.#turn = turn;
  }

  async follow(harness: Harness): Promise<void> {
    const observed = await harness.observeDoc(
      LiveDoc,
      this.#core.root.id,
      {
        advance: (call) => {
          if (call.kind !== "value") return;
          this.#live = call.value;
          this.changed();
        },
        end: () => undefined,
      },
      ctx,
    );
    if (observed) this.#live = observed.value as LiveState;
  }

  organizes(reason: string | undefined): void {
    this.#organizing = reason;
    this.changed();
  }

  /** Said once for all that one commit changed, and after its entries. */
  changed(): void {
    if (this.#due) return;
    this.#due = true;
    queueMicrotask(() => this.say());
  }

  say(): void {
    if (!this.#due) return;
    this.#due = false;
    const next = this.#now();
    const ops = diffRevisions(this.#told as never, next as never) as Op[];
    this.#told = next;
    if (ops.length === 0) return;
    this.said += 1;
    this.#core.emit({ type: "turn_state", run: this.#runs, ops, n: this.said, upTo: this.#core.transcript.getLeafEntry()?.id });
  }

  /** The call being written. What names it is looked for again when another of its arguments has begun, not for each letter. */
  #written({ id, name, arguments: args }: ToolCall): AgentBlock {
    const begun = Object.keys(args).length;
    if (this.#writes?.id !== id || this.#writes.begun !== begun) this.#writes = { id, begun, step: stepBeingWritten(name, args) };
    const { step } = this.#writes;
    return { type: "toolCall", id, name, ...(step ? { step } : {}) };
  }

  #now(): AgentLive {
    // None once the run is over: what follows, the server hears with `agent_settled`.
    const { run } = this.#turn;
    if (run && run !== this.#run) this.#runs += 1;
    this.#run = run ?? this.#run;
    const at = run?.at;
    const organizing = this.#organizing === undefined ? {} : { organizing: this.#organizing };
    if (at === undefined) return { run: this.#runs, ...organizing };
    const { generation, tools = [] } = this.#live;
    const { maxRetries } = this.#core.settings.getRetrySettings();
    const message = generation?.message;
    const failed = generation?.retry;
    if (failed) this.#retry = { attempt: generation.attempt, of: maxRetries, until: failed.at, error: failed.error };
    // Asked again, it is retrying until the model says something: only then it is known that it went through.
    else if (!generation || generation.attempt === 1 || message?.content.length) this.#retry = undefined;
    const calls = tools
      // A result is told in the order of the calls: until then the call is over, and has none.
      .filter(({ callId, status }) => status !== "done" || this.#core.transcript.withholds(callId))
      .map(({ callId, name, status, details }): AgentCall => {
        const { tail, waitsForRoom } = (details as { gooko?: StepSaid } | undefined)?.gooko ?? {};
        return {
          id: callId,
          name,
          is: status === "done" ? "over" : status === "pending" ? "waits" : "runs",
          ...(tail ? { tail } : {}),
          ...(waitsForRoom ? { waitsForRoom } : {}),
        };
      });
    return {
      run: this.#runs,
      at,
      ...organizing,
      ...(this.#retry ? { retry: this.#retry } : {}),
      ...(message
        ? {
            answer: {
              at: message.timestamp,
              blocks: message.content.map((block) =>
                block.type === "toolCall" ? this.#written(block) : { type: block.type, text: block.type === "thinking" ? block.thinking : block.text },
              ),
            },
          }
        : {}),
      ...(calls.length > 0 ? { calls } : {}),
    };
  }
}
