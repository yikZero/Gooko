// One request to the model: the conversation as it is sent, and its answer, told piece by piece as it comes. Durable gets
// the answer whole. What is sent is the transcript as Pi reads it, not Durable's own reading, which words a few things (a
// call without a result) in another way.
import { isDeepStrictEqual } from "node:util";
import { type AssistantMessage, createAssistantMessageEventStream, type Model, type SimpleStreamOptions } from "@earendil-works/pi-ai";
import { convertToLlm } from "@earendil-works/pi-coding-agent";
import type { SubmissionRecord } from "@earendil-works/pi-durable";
import { CacheWarmer } from "./cache-warmer.ts";
import { type Core, messageOf, type StreamCall } from "./core.ts";
import { GivingWay } from "./giving-way.ts";
import { readRetryAfter, requestOptions, sentMessages, withSystemPrompt } from "./requests.ts";
import { plain } from "./transcript.ts";

export interface AnswersHost {
  /** Stops the run that asks; undefined when none does (a start-up finds a request its last agent left open). */
  signal(): AbortSignal | undefined;
  readonly turn: () => number;
  /** The whole system prompt, when an extension replaced it for this run. */
  readonly systemPrompt: () => string | undefined;
  /** The person wrote something they wait to be read. */
  readonly isCalled: () => boolean;
  /** The whole answer, before it is stored. */
  finished(answer: AssistantMessage): Promise<void>;
}

export class Answers {
  readonly #core: Core;
  readonly #host: AnswersHost;
  readonly #warmer: CacheWarmer;
  /** The wait the provider asked for when it refused the last request. */
  waitAsked: number | undefined;
  /** What ends the answer being given early. */
  #way: GivingWay | undefined;

  constructor(core: Core, host: AnswersHost) {
    this.#core = core;
    this.#host = host;
    this.#warmer = new CacheWarmer({
      mode: () => core.settings.getCacheWarmingMode(),
      stream: ({ model, context, options }) => core.models.streamSimple(model, context, options),
      promptTokens: () => {
        const usage = core.lastMessage("assistant")?.usage;
        return usage ? usage.input + usage.cacheRead + usage.cacheWrite : 0;
      },
      decide: (event) => core.runner.emitCacheWarmingDecision(event),
      warmed: ({ provider, model, responseModel, usage }, note) =>
        core.write({ type: "usage", kind: "cache_warm", provider, model: responseModel ?? model, usage, ...(note ? { note } : {}) }),
    });
  }

  settled(): void {
    this.#warmer.settled();
  }

  close(): void {
    this.#warmer.stop();
  }

  /** What is being answered gives way to what the person wrote, if they did and have not taken it back. */
  giveWay(): void {
    if (this.#host.isCalled()) this.#way?.begin();
    else this.#way?.cancel();
  }

  /** What Durable calls for an answer. */
  stream(...[model, _context, request = {}]: StreamCall) {
    const whole = createAssistantMessageEventStream();
    const piece = byArgument((event) => whole.push(event));
    void this.#answer(model, request, piece).then((message) => {
      if (message.stopReason === "error" || message.stopReason === "aborted") whole.push({ type: "error", reason: message.stopReason, error: message });
      else whole.push({ type: "done", reason: message.stopReason as "stop", message });
    });
    return whole;
  }

  async announce(message: AssistantMessage): Promise<void> {
    await this.#core.tell((runner) => runner.emit({ type: "message_start", message }));
  }

  async #answer(model: StreamCall[0], request: NonNullable<StreamCall[2]>, piece: (event: StreamEvent) => void): Promise<AssistantMessage> {
    const { models, settings, transcript } = this.#core;
    const signal = this.#host.signal();
    if (!signal) return failedAnswer(model, "The agent is starting", true);
    this.waitAsked = undefined;
    let message: AssistantMessage | undefined;
    // An answer carries the time it was asked for, and how long it took is counted from there (`writtenAt`).
    const asked = Date.now();
    const way = new GivingWay();
    this.#way = way;
    let whole = false;
    const cutShort = () => (!whole && way.signal.aborted && !signal.aborted ? way.kept(failedAnswer(model, "", false, asked)) : undefined);
    try {
      await this.#core.tell((runner) => runner.emit({ type: "turn_start", turnIndex: this.#host.turn(), timestamp: Date.now() }));
      // It came after the last look at what waits: the model is asked once, with it.
      this.giveWay();
      if (way.signal.aborted && !signal.aborted) throw way.signal.reason;
      const { onPayload: _payload, telemetry: _telemetry, ...rest } = request;
      const options = requestOptions(settings, { ...rest, signal: AbortSignal.any([signal, way.signal]), sessionId: transcript.getSessionId() });
      const messages = sentMessages(convertToLlm(transcript.messages), settings);
      const systemPrompt = this.#host.systemPrompt();
      const context = { messages: systemPrompt === undefined ? messages : withSystemPrompt(messages, systemPrompt) };
      this.#warmer.sent({ model, context, options, isCurrent: this.#stillCurrent(model) });
      const onResponse: SimpleStreamOptions["onResponse"] = async (response, responding) => {
        this.waitAsked = response.status >= 400 ? readRetryAfter(response.headers) : undefined;
        await options.onResponse?.(response, responding);
      };
      const events = models.streamSimple(model, context, { ...options, onResponse });
      let started = false;
      for await (const event of events) {
        whole = event.type === "done";
        if (event.type === "done" || event.type === "error") break;
        const partial = { ...event.partial };
        if (way.endsWith(partial)) break;
        piece(event);
        if (event.type === "start") {
          started = true;
          await this.announce(partial);
        } else if (started) {
          await this.#core.tell((runner) => runner.emit({ type: "message_update", message: partial, assistantMessageEvent: event }));
        }
      }
      message = cutShort() ?? (await events.result());
      message.thinkingLevel = this.#core.thinkingLevel;
      if (!started) await this.announce(message);
    } catch (error) {
      message = cutShort() ?? failedAnswer(model, messageOf(error), signal.aborted, asked);
      await this.announce(message);
    } finally {
      way.close();
      this.#way = undefined;
    }
    return this.#finish(message);
  }

  async #finish(given: AssistantMessage): Promise<AssistantMessage> {
    const changed = await this.#core.tell((runner) => runner.emitMessageEnd({ type: "message_end", message: given }));
    const message = plain(changed?.role === "assistant" ? { ...changed, content: changed.content ?? [], timestamp: given.timestamp } : given);
    await this.#host.finished(message);
    return message;
  }

  #stillCurrent(model: Model<string>): () => boolean {
    const before = this.#core.transcript.messages;
    return () => {
      const { model: chosen, transcript } = this.#core;
      // By what they say: each entry has Pi build the messages of extensions and the summaries of compactions anew.
      return chosen?.id === model.id && chosen.provider === model.provider && isDeepStrictEqual(transcript.messages.slice(0, before.length), before);
    };
  }
}

export function failedAnswer(model: Model<string>, errorMessage: string, aborted: boolean, asked = Date.now()): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: aborted ? "aborted" : "error",
    errorMessage,
    timestamp: asked,
  };
}

export const callsOf = (answer: AssistantMessage | undefined) => (answer?.content ?? []).filter((part) => part.type === "toolCall");

/** How a turn ended, as extensions are told. */
export const outcomeOf = (answer: AssistantMessage | undefined) =>
  answer?.stopReason === "error" || answer?.stopReason === "aborted" ? answer.stopReason : "completed";

/** What Durable says of a run it did not ask the model in (no such model, nothing to answer). */
export const unansweredBecause = ({ reason, detail }: SubmissionRecord & { readonly status: "unanswered" }) =>
  typeof detail === "string" ? detail : `The model was not asked: ${reason}`;

type StreamEvent = Extract<Parameters<ReturnType<typeof createAssistantMessageEventStream>["push"]>[0], { partial: unknown }>;

/**
 * Durable commits what it is handed of an answer, which is most of what one costs while it is written (`PARTIAL_MS`), and
 * of a call the apps show only what names it: known as another of its arguments begins (`stepBeingWritten`), not by the
 * letters of a file being written. Those come together, then. What is left as the call ends Durable takes from the whole.
 */
function byArgument(piece: (event: StreamEvent) => void): (event: StreamEvent) => void {
  const calls = new Map<number, { begun: number; letters: string }>();
  return (event) => {
    if (event.type !== "toolcall_delta") {
      if (event.type === "toolcall_end") calls.delete(event.contentIndex);
      return piece(event);
    }
    const call = calls.get(event.contentIndex) ?? { begun: 0, letters: "" };
    calls.set(event.contentIndex, call);
    call.letters += event.delta;
    const part = event.partial.content[event.contentIndex];
    const begun = part?.type === "toolCall" ? Object.keys(part.arguments).length : 0;
    if (begun === call.begun) return;
    piece({ ...event, delta: call.letters });
    call.begun = begun;
    call.letters = "";
  };
}
