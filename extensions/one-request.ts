// One small model request beside a run, before it settles: no tools, nothing cached, on the session's own provider. What
// it cost is counted with the session's. Whoever asks goes on without an answer when none comes: a failure is a line in
// the server's log.
import { randomUUID } from "node:crypto";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ThinkingLevel } from "../src/shared/thinking.ts";
import { logToHost } from "./host.ts";
import { reasoningOptionFor, type SubagentModel } from "./subagent/models.ts";

/** The text of a message's content, its other blocks left out. */
export const textOf = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.flatMap((part) => (part && typeof part === "object" && part.type === "text" && typeof part.text === "string" ? [part.text] : [])).join("\n");
};

/** The answer's text; undefined when there is none (it failed, took too long, or the person stopped the run). */
export async function oneRequest(
  pi: Pick<ExtensionAPI, "appendUsage">,
  ctx: Pick<ExtensionContext, "modelRegistry" | "signal">,
  /** `kind`: what its cost is filed under and its failures are logged as. */
  request: {
    readonly kind: string;
    readonly model: SubagentModel;
    readonly thinking: ThinkingLevel;
    readonly system: string;
    readonly message: string;
    readonly timeoutMs: number;
  },
): Promise<string | undefined> {
  const { kind, model, timeoutMs } = request;
  const reasoning = reasoningOptionFor(request.thinking);
  const signal = ctx.signal ? AbortSignal.any([ctx.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
  // Stopped by its person (when Pi gives the boundary a signal at all): nothing to report.
  const stopped = () => ctx.signal?.aborted === true;
  const failed = (why: string): undefined => {
    if (!stopped()) logToHost(`${kind}-failed ${why}`);
  };
  try {
    const reply = await ctx.modelRegistry
      .streamSimple(
        model,
        { systemPrompt: request.system, messages: [{ role: "user", content: [{ type: "text", text: request.message }], timestamp: Date.now() }] },
        { signal, cacheRetention: "none", sessionId: randomUUID(), ...(reasoning ? { reasoning } : {}) },
      )
      .result();
    // Settings → Usage, scripts/usage-report.mjs.
    if (reply.usage) pi.appendUsage({ kind, provider: model.provider, model: model.id, usage: reply.usage });
    if (reply.stopReason !== "stop")
      return failed(reply.stopReason === "aborted" ? `no answer within ${timeoutMs / 1000} s` : reply.errorMessage || `ended with ${reply.stopReason}`);
    return stopped() ? undefined : textOf(reply.content);
  } catch (error) {
    return failed(error instanceof Error ? error.message : String(error));
  }
}
