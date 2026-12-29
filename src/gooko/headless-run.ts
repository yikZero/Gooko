// Shared headless `kind: "run"` Pi execution lifecycle for background upkeep runners (Dream, memory capture) and subagents.
import type { ConversationHost, SettledRun } from "../conversations.ts";
import type { GookoHome } from "../home.ts";
import { removeScratch } from "../scratch.ts";
import type { Store } from "../store.ts";
import { lastAssistantFromEntries } from "./helpers.ts";

export interface HeadlessPiJob {
  readonly runId: string;
  readonly commandPrefix: string;
  readonly cwd: string;
  readonly title: string;
  readonly userId: string;
  readonly ownerConversation: string;
  readonly model?: string;
  readonly thinking?: string;
  readonly message: string;
  readonly timeoutMs: number;
}

export interface HeadlessPiResult {
  readonly ok: boolean;
  readonly error?: string;
  /** Its last words, also when it did not get to its end. */
  readonly reply?: string;
  readonly tokensUsed: number;
}

interface UsageEntryLike {
  readonly type?: string;
  readonly usage?: {
    readonly totalTokens?: number;
    readonly input?: number;
    readonly output?: number;
    readonly cacheRead?: number;
    readonly cacheWrite?: number;
  };
  readonly message?: {
    readonly role?: string;
    readonly usage?: {
      readonly totalTokens?: number;
      readonly input?: number;
      readonly output?: number;
      readonly cacheRead?: number;
      readonly cacheWrite?: number;
    };
  };
}

function sumRunTokens(entries: readonly { readonly entry: unknown }[]): number {
  let total = 0;
  for (const { entry } of entries) {
    const e = entry as UsageEntryLike;
    const u = e?.type === "usage" ? e.usage : e?.message?.role === "assistant" ? e.message.usage : undefined;
    if (!u) continue;
    total += u.totalTokens || (u.input ?? 0) + (u.output ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0);
  }
  return total;
}

/** The newest thing the model said after `afterSeq`, whatever it did since. */
function lastWords(entries: readonly { readonly seq: number; readonly entry: unknown }[], afterSeq: number): string {
  for (let end = entries.length; end > 0 && entries[end - 1]!.seq > afterSeq; end -= 1) {
    const text = lastAssistantFromEntries(entries.slice(end - 1, end))?.text;
    if (text) return text;
  }
  return "";
}

export async function runHeadlessPi(
  deps: { readonly home: GookoHome; readonly store: Store; readonly host: Pick<ConversationHost, "command" | "retire"> },
  job: HeadlessPiJob,
  register: (runId: string, resolve: (run: Pick<SettledRun, "aborted" | "exited">) => void) => () => void,
): Promise<HeadlessPiResult> {
  const { home, store, host } = deps;
  const { runId } = job;
  store.upsertConversation({
    id: runId,
    kind: "run",
    cwd: job.cwd,
    title: job.title,
    userId: job.userId,
    ownerConversation: job.ownerConversation,
    origin: "gooko",
    status: "ready",
    model: job.model,
    thinking: job.thinking,
  });
  const { promise: settled, resolve: resolveRun } = Promise.withResolvers<Pick<SettledRun, "aborted" | "exited">>();
  const unregister = register(runId, resolveRun);
  // One that goes on in its conversation has answers from before.
  const before = store.entries(runId, 1).at(-1)?.seq ?? 0;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    void host.command(`abort-${job.commandPrefix}-${runId}`, runId, { type: "abort" }).catch(() => undefined);
    setTimeout(() => resolveRun({ aborted: true }), 15_000).unref();
  }, job.timeoutMs);
  timer.unref();
  try {
    const ack = await host.command(`${job.commandPrefix}-${runId}`, runId, { type: "prompt", message: job.message });
    if (ack.t !== "ack" || ack.status === "failed") {
      return { ok: false, error: ack.t === "ack" ? (ack.error ?? "could not start") : "could not start", tokensUsed: 0 };
    }
    const outcome = await settled;
    const entries = store.entries(runId, 120);
    const last = lastAssistantFromEntries(entries, before);
    const tokensUsed = sumRunTokens(entries.filter(({ seq }) => seq > before));
    // Cut off in the middle of a step, its last message has no words: what it said before is what there is.
    const cutOff = timedOut || outcome.aborted || outcome.exited || last?.error;
    const words = last?.text || (cutOff ? lastWords(entries, before) : "");
    const reply = words ? { reply: words } : {};
    if (timedOut) return { ok: false, error: `took more than ${Math.round(job.timeoutMs / 60_000)} minutes`, ...reply, tokensUsed };
    if (cutOff) return { ok: false, error: last?.error || "stopped midway", ...reply, tokensUsed };
    return { ok: true, ...reply, tokensUsed };
  } finally {
    clearTimeout(timer);
    unregister();
    await host.retire(runId, { force: true }).catch(() => undefined);
    removeScratch(home, runId);
    store.setStatus(runId, "archived");
  }
}
