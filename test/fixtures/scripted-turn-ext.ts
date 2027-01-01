// A model that does what the newest message scripts: `SCRIPT [[part, …], …]`, one list for each of its answers, written
// piece by piece as a model does. In place of scripted-provider-ext.ts's where a test is about how a turn goes, and not
// about what is said in it. Its `wait` is a tool that takes as long and ends as it is told.
import { createAssistantMessageEventStream, type JsonObject, parseStreamingJson } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { WAITS_FOR_ROOM } from "../../src/shared/room-wait.ts";

/** One part of an answer. `error`: it fails there, the first time. `tokens`: what the request is said to have had. `ms`: between two pieces. `deaf`: how long it takes to hear of a Stop. */
export type ScriptPart =
  | { readonly think: string }
  | { readonly say: string }
  | { readonly call: readonly [name: string, args: JsonObject] }
  | { readonly error: string }
  | { readonly tokens: number }
  | { readonly ms: number }
  | { readonly deaf: number };

/** The message that has the model answer so. */
export const script = (...answers: readonly (readonly ScriptPart[])[]): string => `SCRIPT ${JSON.stringify(answers)}`;

type Stream = ReturnType<typeof createAssistantMessageEventStream>;
type Answer = Parameters<Stream["end"]>[0] & object;
type Told = Parameters<Stream["push"]>[0];
type Block = Answer["content"][number];

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    const wake = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", wake, { once: true });
  });

const textOf = (content: unknown): string =>
  typeof content === "string" ? content : Array.isArray(content) ? content.map((part: { text?: string }) => part.text ?? "").join("\n") : "";

const failed = new Set<string>();

interface Asked {
  readonly model: { readonly api: string; readonly provider: string; readonly id: string };
  readonly messages: readonly { readonly role: string; readonly content: unknown }[];
  readonly signal: AbortSignal | undefined;
}

async function answer(stream: Stream, { model, messages, signal }: Asked): Promise<void> {
  const asked = messages.findLastIndex((message) => message.role === "user" && textOf(message.content).includes("SCRIPT ["));
  const scripted = /SCRIPT (.*)/.exec(textOf(messages[asked]?.content))?.[1];
  const answers: readonly (readonly ScriptPart[])[] = scripted ? JSON.parse(scripted) : [[{ say: "ok" }]];
  const nth = messages.slice(asked + 1).filter((message) => message.role === "assistant").length;
  const parts = answers[nth] ?? [{ say: "done" }];
  const startedAt = Date.now();
  const input = parts.find((part) => "tokens" in part)?.tokens ?? 10;
  const deaf = parts.find((part) => "deaf" in part)?.deaf ?? 0;
  const pace = parts.find((part) => "ms" in part)?.ms ?? 30;
  const content: Block[] = [];
  const message = (extra: Partial<Answer> = {}): Answer =>
    structuredClone({
      role: "assistant",
      content,
      api: model.api,
      provider: model.provider,
      model: model.id,
      stopReason: content.some((block) => block.type === "toolCall") ? "toolUse" : "stop",
      timestamp: startedAt,
      usage: { input, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: input + 5, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      ...extra,
    } as Answer);
  const broke = (stopReason: "error" | "aborted", errorMessage: string) =>
    stream.push({ type: "error", reason: stopReason, error: message({ stopReason, errorMessage }) });

  await sleep(80, signal);
  stream.push({ type: "start", partial: message() });
  for (const part of parts) {
    if ("error" in part) {
      const which = `${asked}:${nth}:${part.error}`;
      if (failed.has(which)) continue;
      failed.add(which);
      return void broke("error", part.error);
    }
    if (!("think" in part || "say" in part || "call" in part)) continue;
    const contentIndex = content.length;
    const kind = "think" in part ? "thinking" : "say" in part ? "text" : "toolcall";
    const whole = "think" in part ? part.think : "say" in part ? part.say : JSON.stringify(part.call[1]);
    const grow = (so: string): Block => {
      if ("think" in part) return { type: "thinking", thinking: so };
      if ("say" in part) return { type: "text", text: so };
      return { type: "toolCall", id: `call-${startedAt}-${contentIndex}`, name: part.call[0], arguments: parseStreamingJson(so) };
    };
    content.push(grow(""));
    stream.push({ type: `${kind}_start`, contentIndex, partial: message() } as Told);
    let written = "";
    for (const delta of whole.match(/[\s\S]{1,8}/g) ?? []) {
      await sleep(pace, signal);
      if (signal?.aborted) {
        await sleep(deaf);
        return void broke("aborted", "Request was aborted");
      }
      written += delta;
      content[contentIndex] = grow(written);
      stream.push({ type: `${kind}_delta`, contentIndex, delta, partial: message() } as Told);
    }
    const ended = kind === "toolcall" ? { toolCall: content[contentIndex] } : { content: whole };
    stream.push({ type: `${kind}_end`, contentIndex, ...ended, partial: message() } as Told);
  }
  const done = message();
  stream.push({ type: "done", reason: done.stopReason as "stop", message: done });
}

export default function scriptedTurn(pi: ExtensionAPI): void {
  // What Gooko does at the end of a turn takes a moment, as its checks do.
  pi.on("agent_before_settle", () => sleep(250));
  pi.registerTool({
    name: "wait",
    label: "Wait",
    description: "Waits",
    parameters: Type.Object({
      ms: Type.Number(),
      says: Type.Optional(Type.String()),
      fails: Type.Optional(Type.Boolean()),
      waitsForRoom: Type.Optional(Type.Number()),
      image: Type.Optional(Type.String()),
    }),
    execute: async (_id, args, signal, onUpdate) => {
      if (args.waitsForRoom) {
        onUpdate?.({ content: [{ type: "text", text: "Waiting for room on the computer" }], details: { ...WAITS_FOR_ROOM } });
        await sleep(args.waitsForRoom, signal);
        onUpdate?.({ content: [], details: {} });
      }
      await sleep(args.ms, signal);
      if (signal?.aborted) throw new Error("aborted");
      if (args.fails) throw new Error("it failed");
      const image = args.image ? [{ type: "image" as const, data: args.image, mimeType: "image/png" }] : [];
      return { content: [{ type: "text", text: args.says ?? "waited" }, ...image], details: {} };
    },
  });
  pi.registerProvider("gooko-scripted", {
    baseUrl: "http://127.0.0.1:1",
    api: "gooko-scripted" as never,
    apiKey: "scripted-test-key",
    models: [
      {
        id: "default",
        name: "Gooko Scripted Test Model",
        reasoning: true,
        input: ["text", "image"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128_000,
        maxTokens: 4096,
      },
    ],
    streamSimple: ((model: Asked["model"], context: { messages: Asked["messages"] }, options?: { signal?: AbortSignal }) => {
      const stream = createAssistantMessageEventStream();
      void answer(stream, { model, messages: context.messages, signal: options?.signal });
      return stream;
    }) as never,
  });
}
