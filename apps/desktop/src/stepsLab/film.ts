// PROTOTYPE (branch desktop-steps-hierarchy): a made-up turn as the host streams it, beat by beat, on a clock of its own,
// so that any moment of it can be shown and it can be played from there.
import type { DraftToolCall, ProjectedEntry } from "../../../../src/protocol.ts";
import { toolStepOf } from "../../../../src/shared/tool-step.ts";
import type { ConversationView } from "../clientTypes.ts";
import { answer, type Call, type Message, type Say, type Scene } from "./scenes.ts";

export type Ending = "done" | "stopped" | "error" | "ask";
/** `base`: when the turn's first moment was, in real time. */
type Change = (view: ConversationView, base: number) => ConversationView;
interface Beat {
  readonly at: number;
  readonly change: Change;
}
type Entry = ProjectedEntry;
type Part = Extract<Entry, { kind: "assistant" }>["parts"][number];

const CHARS = 5;
const CHARS_MS = 45;
export const ASK_CALL = "ask-1";

export class Film {
  readonly #beats: Beat[] = [];
  readonly middleAt: number;
  readonly endAt: number;
  #at = 0;
  #seq = 10;
  readonly #lead: number;

  constructor(scene: Scene, ending: Ending, l: Say) {
    this.#lead = scene.leadMs ?? 0;
    const messages = ending === "done" ? scene.messages : scene.messages.slice(0, scene.middle.message + 1);
    this.#store({ kind: "user", text: scene.ask } as Entry);
    this.#beat((v, base) => ({ ...v, state: { running: true, streaming: true, turnStartedAt: base - this.#lead } }));
    this.#at += 500;
    let middleAt = 0;
    messages.forEach((message, i) => {
      const stops = ending === "stopped" && i === messages.length - 1;
      const callsAt = this.#message(message, stops);
      if (i === scene.middle.message) middleAt = callsAt + (scene.middle.afterMs ?? 0);
    });
    if (ending === "done") this.#message({ say: answer(l) }, false);
    if (ending === "error") {
      this.#at += 900;
      this.#store({
        kind: "assistant",
        parts: [],
        stop: { kind: "error", errorKind: "overloaded", message: "529 Overloaded", raw: "529 Overloaded" },
      });
    }
    if (ending === "ask") this.#asks(l);
    else this.#beat((v) => ({ ...v, state: { running: false, streaming: false }, draft: { parts: [] } }));
    this.middleAt = middleAt;
    this.endAt = this.#at;
  }

  /** The conversation as it is at `time` of a turn that began at `base`. */
  viewAt(from: ConversationView, time: number, base: number): ConversationView {
    let view = from;
    for (const beat of this.#beats) if (beat.at <= time) view = beat.change(view, base);
    return view;
  }

  /** What happens after `from`, up to `to`. */
  between(view: ConversationView, from: number, to: number, base: number): ConversationView {
    let next = view;
    for (const beat of this.#beats) if (beat.at > from && beat.at <= to) next = beat.change(next, base);
    return next;
  }

  #beat(change: Change): void {
    this.#beats.push({ at: this.#at, change });
  }

  #store(entry: Partial<Entry>, tools?: (base: number) => readonly DraftToolCall[]): void {
    const seq = this.#seq++;
    const at = this.#at;
    const turnMs = at + this.#lead;
    this.#beat((v, base) => ({
      ...v,
      entries: [...v.entries, { seq, id: `lab-${seq}`, timestamp: base + at, turnMs, ...entry } as Entry],
      total: v.total + 1,
      draft: { parts: tools?.(base) ?? [] },
    }));
  }

  /** Writes a message and runs its calls; returns when they began. */
  #message({ think, say, calls = [] }: Message, stops: boolean): number {
    const written: { type: "thinking" | "text"; text: string }[] = [
      ...(think ? [{ type: "thinking" as const, text: think }] : []),
      ...(say ? [{ type: "text" as const, text: say }] : []),
    ];
    const began = this.#at;
    for (const [i, { type, text }] of written.entries()) {
      const before = written.slice(0, i).map((part) => ({ ...part, done: true }));
      const size = type === "thinking" ? 40 : CHARS;
      for (let n = size; n < text.length + size; n += size) {
        const now = text.slice(0, n);
        this.#at += CHARS_MS;
        this.#beat((v) => ({ ...v, draft: { parts: [...before, { type, text: now, done: now === text }] } }));
      }
      if (type === "thinking") this.#at += 300;
    }
    this.#at += 120;
    const callsAt = this.#at;
    const ids = calls.map((_, i) => `call-${this.#seq}-${i}`);
    const running = (done: ReadonlySet<string>) => (base: number) =>
      calls.flatMap((call, i): DraftToolCall[] =>
        done.has(ids[i]!)
          ? []
          : [{ type: "tool_call", callId: ids[i]!, name: call.name, args: call.args, step: toolStepOf(call.name, call.args), startedAt: base + callsAt }],
      );
    const parts: Part[] = [
      ...written.map(({ type, text }) => ({ type, text }) as Part),
      ...calls.map((call, i) => ({ type: "tool_call", callId: ids[i]!, name: call.name, args: call.args, step: toolStepOf(call.name, call.args) }) as Part),
    ];
    this.#store(
      { kind: "assistant", parts, ...(think ? { thinkingMs: callsAt - began } : {}), ...(calls.length ? { expectingTools: true } : {}) } as Partial<Entry>,
      running(new Set()),
    );
    if (stops) this.#stop(calls, ids, callsAt);
    else {
      const done = new Set<string>();
      for (const [call, id] of calls.map((call, i) => [call, ids[i]!] as const).sort(([a], [b]) => a.ms - b.ms)) {
        done.add(id);
        this.#at = callsAt + call.ms;
        this.#store(
          {
            kind: "tool_result",
            callId: id,
            toolName: call.name,
            isError: Boolean(call.failed),
            output: call.out ?? "ok",
            durationMs: call.ms,
          } as Partial<Entry>,
          running(new Set(done)),
        );
      }
      this.#at += 450;
    }
    return callsAt;
  }

  #stop(calls: readonly Call[], ids: readonly string[], callsAt: number): void {
    this.#at = callsAt + 1200;
    for (const [i, call] of calls.entries())
      this.#store({
        kind: "tool_result",
        callId: ids[i]!,
        toolName: call.name,
        isError: true,
        aborted: true,
        output: "Stopped",
        durationMs: 1200,
      } as Partial<Entry>);
    this.#store({ kind: "assistant", parts: [], stop: { kind: "aborted", brokenOff: ids } } as Partial<Entry>);
  }

  #asks(l: Say): void {
    const question = {
      id: `${ASK_CALL}-0`,
      callId: ASK_CALL,
      index: 0,
      kind: "decision" as const,
      multiSelect: false,
      header: l("Slow maps", "地图加载慢"),
      question: l("How long should the export wait for the map?", "导出最多等地图多久？"),
      options: [
        { id: "10", title: l("10 seconds", "10 秒"), label: l("10 seconds", "10 秒") },
        { id: "30", title: l("30 seconds", "30 秒"), label: l("30 seconds", "30 秒") },
      ],
    };
    this.#message({ say: l("One thing is yours to decide.", "有一件事要你定。") }, false);
    const args = { questions: [question] };
    const call: Part = { type: "tool_call", callId: ASK_CALL, name: "ask_user", args, step: toolStepOf("ask_user", args), questions: [question] };
    const at = this.#at;
    this.#store({ kind: "assistant", parts: [call], expectingTools: true }, (base) => [
      { type: "tool_call", callId: ASK_CALL, name: "ask_user", args, step: toolStepOf("ask_user", args), startedAt: base + at },
    ]);
  }
}
