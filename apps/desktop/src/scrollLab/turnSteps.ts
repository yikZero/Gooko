// A turn, as the scroll lab replays it.
import type { DraftToolCall, ProjectedEntry } from "../../../../src/protocol.ts";
import type { ConversationView } from "../clientTypes.ts";

export const WORKING = { running: true, streaming: true, turnStartedAt: Date.now() };

export interface Step {
  readonly tags: readonly string[];
  readonly f: (v: ConversationView) => ConversationView;
}
/**
 * A turn as the host streams it: the owner's message lands, each reply streams in and is stored, its tools run until
 * their results are stored, and the run ends (`settle`). Tags name the moments scenarios act at.
 */
export function turnSteps(turn: ProjectedEntry[]): Step[] {
  const steps: Step[] = [];
  const [user, ...rest] = turn;
  steps.push({
    tags: ["user"],
    f: (v) => ({ ...v, entries: [...v.entries, user!], total: v.total + 1, state: WORKING, draft: { parts: [] } }),
  });
  const results = rest.filter((e) => e.kind === "tool_result").length;
  let resultsSeen = 0;
  let tools: DraftToolCall[] = [];
  for (const e of rest) {
    if (e.kind === "assistant") {
      const texts = e.parts.filter((p) => p.type === "text" || p.type === "thinking") as { type: "text" | "thinking"; text: string }[];
      texts.forEach((p, pi) => {
        for (const frac of [0.15, 0.4, 0.7, 1]) {
          const blocks = texts
            .slice(0, pi + 1)
            .map((q, qi) => ({ type: q.type, text: qi < pi ? q.text : q.text.slice(0, Math.ceil(q.text.length * frac)), done: qi < pi }));
          const t = tools;
          const tag = p.type === "text" ? `answer:${Math.round(frac * 100)}` : `thinking:${Math.round(frac * 100)}`;
          steps.push({ tags: [tag], f: (v) => ({ ...v, draft: { parts: [...t, ...blocks] } }) });
        }
      });
      for (const p of e.parts)
        if (p.type === "tool_call")
          tools = [...tools, { type: "tool_call", callId: p.callId, name: p.name, args: p.args, step: p.step, startedAt: Date.now() }];
      const t = tools;
      steps.push({ tags: ["stored"], f: (v) => ({ ...v, entries: [...v.entries, e], total: v.total + 1, draft: { parts: t } }) });
    } else if (e.kind === "tool_result") {
      tools = tools.filter((tool) => tool.callId !== e.callId);
      const t = tools;
      resultsSeen += 1;
      const tags = [`result:${resultsSeen}`, ...(resultsSeen === results ? ["last-result"] : [])];
      steps.push({ tags, f: (v) => ({ ...v, entries: [...v.entries, e], total: v.total + 1, draft: { parts: t } }) });
    } else {
      steps.push({ tags: [e.kind], f: (v) => ({ ...v, entries: [...v.entries, e], total: v.total + 1 }) });
    }
  }
  steps.push({ tags: ["settle"], f: (v) => ({ ...v, state: { running: false, streaming: false }, draft: { parts: [] } }) });
  return steps;
}
