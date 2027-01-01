// A turn, as the scroll lab replays it.
import type { ProjectedEntry } from "../../../../src/protocol.ts";
import type { LivePart, LiveStep, LiveTurn, NowIs } from "../../../../src/shared/live-turn.ts";
import type { ConversationView } from "../clientTypes.ts";

/** A turn at work, as the server tells of it. Without an id its message is not stored yet. */
export const liveTurn = (now: NowIs, more: Partial<LiveTurn> = {}): LiveTurn => ({
  clock: { since: Date.now() },
  now: { ...now, since: Date.now() },
  steps: {},
  ...more,
});

export interface Step {
  readonly tags: readonly string[];
  readonly f: (v: ConversationView) => ConversationView;
}
/** The view with more stored, and the turn as it is from then on. */
export const stores =
  (entries: readonly ProjectedEntry[], turn: LiveTurn | undefined) =>
  (v: ConversationView): ConversationView => ({
    ...v,
    entries: [...v.entries, ...entries],
    total: v.total + entries.length,
    turn,
  });

/**
 * A turn as the host streams it: the owner's message lands, each reply streams in and is stored, its tools run until
 * their results are stored, and the run ends (`settle`). Tags name the moments scenarios act at.
 */
export function turnSteps(turn: readonly ProjectedEntry[]): Step[] {
  const steps: Step[] = [];
  const [user, ...rest] = turn;
  const clock = { since: Date.now() };
  let calls: Record<string, LiveStep> = {};
  let now: LiveTurn["now"] = { is: "starting", since: Date.now() };
  /** From one thing to another it has a new time; further letters or calls of the same are still the same. */
  const live = (is: NowIs, answer?: LiveTurn["answer"]): LiveTurn => {
    const isSame = now.is === is.is && JSON.stringify({ ...now, since: 0, calls: 0 }) === JSON.stringify({ ...is, since: 0, calls: 0 });
    now = { ...is, since: isSame ? now.since : Date.now() };
    return { id: user!.id, clock, now, ...(answer ? { answer } : {}), steps: calls };
  };
  const working = (): NowIs => (Object.keys(calls).length > 0 ? { is: "working", calls: Object.keys(calls) } : { is: "thinking" });
  const lazily = (tags: readonly string[], f: Step["f"]) => steps.push({ tags, f });

  lazily(["user"], (v) => stores([user!], live({ is: "thinking" }))(v));
  const results = rest.filter((e) => e.kind === "tool_result").length;
  let resultsSeen = 0;
  for (const e of rest) {
    if (e.kind === "assistant") {
      const parts: LivePart[] = e.parts.flatMap((p, i) => (p.type === "tool_call" ? [] : [{ type: p.type, id: p.id ?? `${e.id}:${i}`, text: p.text }]));
      parts.forEach((part, at) => {
        for (const frac of [0.15, 0.4, 0.7, 1]) {
          const written = [...parts.slice(0, at), { ...part, text: part.text.slice(0, Math.ceil(part.text.length * frac)) }];
          const is: NowIs = part.type === "text" ? { is: "saying", part: part.id } : { is: "thinking", part: part.id };
          const tag = `${part.type === "text" ? "answer" : "thinking"}:${Math.round(frac * 100)}`;
          lazily([tag], (v) => ({ ...v, turn: live(is, { at: e.seq, parts: written }) }));
        }
      });
      const made = e.parts.flatMap((p) => (p.type === "tool_call" ? [p] : []));
      for (const p of made) {
        lazily(["writing"], (v) => ({ ...v, turn: live({ is: "writing", callId: p.callId, name: p.name, step: p.step }, { at: e.seq, parts }) }));
      }
      lazily(["stored"], (v) => {
        calls = { ...calls, ...Object.fromEntries(made.map((p) => [p.callId, { is: "runs" as const, startedAt: Date.now() }])) };
        return stores([e], live(made.length > 0 ? working() : { is: "closing", answered: true }))(v);
      });
    } else if (e.kind === "tool_result") {
      resultsSeen += 1;
      const tags = [`result:${resultsSeen}`, ...(resultsSeen === results ? ["last-result"] : [])];
      lazily(tags, (v) => {
        const { [e.callId]: _, ...others } = calls;
        calls = others;
        return stores([e], live(working()))(v);
      });
    } else {
      lazily([e.kind], (v) => stores([e], v.turn)(v));
    }
  }
  lazily(["settle"], (v) => ({ ...v, turn: undefined }));
  return steps;
}
