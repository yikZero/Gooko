// What Gooko's server and the process of a conversation's agent (src/agent/worker.ts) say to each other: one JSON object
// a line, commands and answers on the agent's stdin, events and questions on its stdout. The commands an agent runs
// cannot reach either: they get pipes of their own.

import type { Op } from "@earendil-works/chord/delta";
import type { ImageContent, Model, ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { JsonAgentSessionEvent, SessionEntry } from "@earendil-works/pi-coding-agent";

/** What a conversation's kind and project decide about its agent. */
export interface AgentSetup {
  /** Directories with skills. */
  readonly skills?: readonly string[];
  /** Directories with prompt templates. */
  readonly prompts?: readonly string[];
  /** Extensions beside Gooko's own (tests and evals). */
  readonly extensions?: readonly string[];
  /** Exactly these tools, or none; the usual ones when not given. */
  readonly tools?: readonly string[] | "none";
  /** Tools it never gets: names, or patterns with `*`. */
  readonly withoutTools?: readonly string[];
  /** false: no MCP server is connected. */
  readonly mcp?: false;
  /** false: AGENTS.md and CLAUDE.md of its directory are not read. */
  readonly contextFiles?: false;
  /** false: extensions, skills and prompt templates of the person's Pi folder stay out. */
  readonly personal?: false;
}

/** What the process is started with (its one argument, as JSON). */
export interface AgentOptions extends AgentSetup {
  readonly sessionDir: string;
  /** The conversation it goes on with: its store, or the JSONL file it had before it got one. */
  readonly sessionFile?: string;
  /** A file with what Gooko adds to the system prompt. */
  readonly appendSystemPrompt?: string;
  /** provider/id; a conversation that goes on keeps its own when this is not given. */
  readonly model?: string;
  readonly thinking?: ModelThinkingLevel;
  /** It goes on with a turn (`go_on` comes next). */
  readonly goesOn?: boolean;
}

/** A steer joins the running turn at its next step; a follow-up starts when it is done. */
export type QueueMode = "steer" | "followUp";
export interface QueuedId {
  readonly id: string;
  readonly mode: QueueMode;
}
/** With what the server shows of it (`TrackedQueuedItem`): the agent keeps that beside the message, for a server that starts after it. */
export interface QueuedPlace extends QueuedId {
  /** Its person waits for it: as a steer, it does not wait for the answer being given to end. */
  readonly now?: boolean | undefined;
  readonly shown?: unknown;
}
/** Where a waiting message goes, and what it says and shows from now on (as it was, when `message` is not given). */
export interface QueueChange extends QueuedPlace {
  readonly message?: string;
  readonly images?: readonly ImageContent[];
}

/** What became of a prompt. "compacting": nothing yet; it can be sent again when the compaction going on is over. "stopped": a Stop came
 * while it was taken, and nothing came of it. "resumed": the turn that rested on the question it answers goes on, and it is no message. */
export type Disposition = "started" | "resumed" | "queued" | "handled" | "compacting" | "stopped";

export interface AgentState {
  readonly model?: Model<string> | undefined;
  readonly thinkingLevel: ModelThinkingLevel;
  readonly isStreaming: boolean;
  readonly isCompacting: boolean;
  /** The call that waits for its person in a turn that rests (src/agent/rests.ts): a prompt that `answers` it goes on with the turn. */
  readonly restsOn?: string | undefined;
  /** The messages that wait. An agent that is not at work has some only when the one before it died. */
  readonly waiting: readonly QueuedPlace[];
  readonly sessionFile?: string | undefined;
}

interface Exchanges {
  get_state: [object, AgentState];
  /**
   * The entries stored after `since`; all of them without it, or when it is not of this conversation. With the newest
   * entry there is, and how often the agent had told of its turn by then (`TurnState.n`).
   */
  get_entries: [{ readonly since?: string }, { readonly entries: SessionEntry[]; readonly upTo: string | undefined; readonly said: number }];
  get_models: [object, { readonly models: readonly Model<string>[] }];
  set_model: [{ readonly provider: string; readonly modelId: string }, unknown];
  set_thinking_level: [{ readonly level: ModelThinkingLevel }, unknown];
  /**
   * `queue`: its name and place among the waiting messages when a turn is running; refused then without it. `answers`:
   * the call of the question it answers. A turn that rests on that call goes on, and the call asks the server for the answer.
   */
  prompt: [
    { readonly message: string; readonly images?: readonly ImageContent[]; readonly queue?: QueuedPlace; readonly answers?: string | undefined },
    { readonly disposition: Disposition },
  ];
  /** Goes on with the turn the last agent died in, for the `time`th time. `goesOn`: false when nothing was left to do. */
  go_on: [{ readonly time: number }, { readonly goesOn: boolean }];
  /**
   * The messages that wait from now on, in this order; the ones left out are withdrawn, and one the model has got
   * meanwhile does not come back. No `queue_update` follows: the answer says it all.
   */
  arrange_queue: [{ readonly order: readonly QueueChange[] }, { readonly waiting: readonly QueuedId[]; readonly withdrawn: readonly QueuedId[] }];
  /**
   * The first half of a Stop (`abort` is the other): withdraws every message handed over that the model has not read, and
   * answers which. One that has no place yet is among them, also one told "compacting"; a prompt still to be answered is
   * then told "stopped". What is not named is in the conversation or about to be. No `queue_update` follows.
   */
  clear_queue: [object, { readonly withdrawn: readonly QueuedId[] }];
  /** Ends the running turn or compaction; answered when it has ended. */
  abort: [object, unknown];
}

export type CommandType = keyof Exchanges;
export type CommandOf<T extends CommandType> = { readonly type: T } & Exchanges[T][0];
export type AnswerOf<T extends CommandType> = Exchanges[T][1];
export type AgentCommand = { [T in CommandType]: CommandOf<T> }[CommandType];

export interface ExtensionError {
  readonly type: "extension_error";
  readonly extensionPath: string;
  readonly event: string;
  readonly error: string;
}

/** What waits now; `taken`: the one that left to be read, which is in the conversation a moment later. */
export interface QueueUpdate {
  readonly type: "queue_update";
  readonly waiting: readonly QueuedId[];
  readonly taken?: string;
}

/** What changed in what the agent says of its turn (`AgentLive`, src/shared/live-turn.ts). */
export interface TurnState {
  readonly type: "turn_state";
  /** Which of the agent's runs it is of (`AgentLive.run`). */
  readonly run: number;
  readonly ops: readonly Op[];
  /** Counted from 1: `get_entries` answers with the last one said before it (`said`). */
  readonly n: number;
  /** The newest entry by then. */
  readonly upTo: string | undefined;
}

/** It is at work on a run. Said again when that goes on after an answer that had ended the work. */
export interface AgentStart {
  readonly type: "agent_start";
  /** The newest entry by then: the first time, none is of the run yet. What is stored by the time this is read may be. */
  readonly after?: string | undefined;
}

/** What the apps are shown of a turn is in `turn_state`. What is written and printed meanwhile goes to the extensions alone. */
type Untold = "message_start" | "message_update" | "tool_execution_update" | "auto_retry_start" | "auto_retry_end";

export type AgentEvent =
  Exclude<JsonAgentSessionEvent, { type: "queue_update" | "agent_start" | Untold }> | AgentStart | QueueUpdate | ExtensionError | TurnState;

/** Server to agent. */
export type ToAgent = (AgentCommand & { readonly id: string }) | { readonly type: "host_answer"; readonly id: string; readonly answer?: unknown };

/** Agent to server. */
export type FromAgent =
  | AgentEvent
  | { readonly type: "response"; readonly id: string; readonly data?: unknown; readonly error?: string }
  | { readonly type: "host_call"; readonly id: string; readonly method: string; readonly payload: unknown }
  /** Nobody waits for the answer of that call any more: its turn was stopped. */
  | { readonly type: "host_drop"; readonly id: string }
  | { readonly type: "log"; readonly line: string };
