// The scroll lab's scenarios about a message sent while a turn runs: what is on screen stays where it is.
import { flushSync } from "react-dom";
import type { ProjectedEntry, QueuedMessage } from "../../../../src/protocol.ts";
import type { ConversationView } from "../clientTypes.ts";

/** The live turn's head while there is nothing more to say, in the language of the machine. */
export const SAYS_THINKING = /^(Thinking|思考中)$/;

type Change = (view: ConversationView) => ConversationView;
interface Lab {
  readonly history: ProjectedEntry[];
  /** A person's message, and the turn it begins. */
  readonly turn: ProjectedEntry[];
  readonly working: ConversationView["state"];
  readonly mount: (entries: ProjectedEntry[]) => Promise<void>;
  readonly sendEcho: (turn: ProjectedEntry[]) => Promise<void>;
  readonly apply: (change: Change) => Promise<unknown>;
  readonly setView: (change: Change) => void;
  readonly setSteers: (items: QueuedMessage[]) => void;
  /** The messages sent from here that begin a turn. */
  readonly clearSending: () => void;
  readonly scrollToBottom: () => void;
  readonly snap: (name: string) => Promise<void>;
  readonly sleep: (ms: number) => Promise<unknown>;
  readonly frame: () => Promise<unknown>;
  readonly box: () => HTMLElement;
  readonly row: (id: string) => Element | null;
  readonly topOf: (el: Element | null | undefined) => number | null;
  readonly truthy: (name: string, ok: boolean, detail?: string) => void;
  readonly atMost: (name: string, value: number, limit: number) => void;
  readonly hold: number;
}

export const steeringScenarios = (lab: Lab): Record<string, () => Promise<unknown>> => ({
  /**
   * A message sent while the model thinks: the answer gives way to it. The message landing changes nothing on screen,
   * and the steps above it stay open, also once the turn is over.
   */
  async sendWhileThinking() {
    await lab.mount(lab.history);
    const answerAt = lab.turn.findLastIndex((e) => e.kind === "assistant");
    const [answer, before] = [lab.turn[answerAt] as Extract<ProjectedEntry, { kind: "assistant" }>, lab.turn.slice(0, answerAt)];
    const thinks: ConversationView["draft"] = { parts: [{ type: "thinking", text: "Which of the two is better? ".repeat(8), done: false }] };
    await lab.apply((v) => ({ ...v, entries: [...v.entries, ...before], total: v.total + before.length, state: lab.working, draft: thinks }));
    await lab.sleep(500);
    const above = lab.turn.find((e) => e.kind === "assistant")!.id;
    const text = "Also check the settings page.";
    flushSync(() => lab.setSteers([{ id: "q1", mode: "steer", text, ownWords: true, createdAt: Date.now() }]));
    lab.scrollToBottom();
    await lab.sleep(1000);
    await lab.snap("sent-while-thinking");
    const bubble = () => [...lab.box().querySelectorAll("*")].filter((el) => el.children.length === 0 && el.textContent === text);
    const was = lab.topOf(bubble()[0]);
    const kept = lab.row(above)!.getBoundingClientRect().height;
    const seen: { bubbles: number; moved: number }[] = [];
    let watching = true;
    const watch = (async () => {
      while (watching) {
        const all = bubble();
        seen.push({ bubbles: all.length, moved: Math.abs((lab.topOf(all[0]) ?? Number.POSITIVE_INFINITY) - was!) });
        await lab.frame();
      }
    })();
    const entry: ProjectedEntry = { seq: answer.seq, id: "steered", kind: "user", text, key: "q1" };
    flushSync(() => {
      lab.setView((v) => ({ ...v, entries: [...v.entries, entry], total: v.total + 1, draft: { parts: [] } }));
      lab.setSteers([]);
    });
    for (let i = 0; i < 10; i++) await lab.frame();
    watching = false;
    await watch;
    lab.truthy("one message in every frame", seen.length > 0 && seen.every(({ bubbles }) => bubbles === 1), JSON.stringify(seen.map(({ bubbles }) => bubbles)));
    lab.atMost("it stays where it is as it lands", Math.max(...seen.map(({ moved }) => moved)), lab.hold);
    const asked = { ...lab.working, turnStartedAt: Date.now() };
    await lab.apply((v) => ({ ...v, state: asked, draft: { parts: [{ type: "thinking", text: "Which", done: false }] } }));
    const thinking = [...lab.box().querySelectorAll("*")].filter((el) => el.children.length === 0 && SAYS_THINKING.test(el.textContent)).length;
    lab.truthy("that it thinks is said once", thinking === 1, String(thinking));
    const next: ProjectedEntry = { ...answer, seq: answer.seq + 1, id: "answer-to-it" };
    await lab.apply((v) => ({ ...v, entries: [...v.entries, next], total: v.total + 1, state: { running: false, streaming: false }, draft: { parts: [] } }));
    await lab.sleep(500);
    await lab.snap("answered");
    lab.atMost("the steps above stay open when the turn is over", Math.abs(lab.row(above)!.getBoundingClientRect().height - kept), lab.hold);
  },

  /** Idle, sends twice before the turn has begun: the second message and the line of what comes next stay where they are. */
  async sendTwiceAtOnce() {
    await lab.mount(lab.history);
    await lab.sendEcho(lab.turn);
    const text = "Also check the settings page.";
    flushSync(() => lab.setSteers([{ id: "q1", mode: "steer", text, ownWords: true, createdAt: Date.now() }]));
    lab.scrollToBottom();
    await lab.sleep(1000);
    const second = () => [...lab.box().querySelectorAll("*")].find((el) => el.children.length === 0 && el.textContent === text);
    const first = () =>
      [...lab.box().querySelectorAll("*")].find((el) => el.children.length === 0 && el.textContent === (lab.turn[0] as { text: string }).text);
    const apart = () => lab.topOf(second())! - lab.topOf(first())!;
    const was = apart();
    lab.truthy("nothing between the two", was > 0 && was < 200, String(was));
    await lab.apply((v) => ({ ...v, state: lab.working }));
    await lab.sleep(200);
    lab.atMost("as the turn begins", Math.abs(apart() - was), lab.hold);
    const entry: ProjectedEntry = { seq: lab.turn[0]!.seq + 1, id: "steered", kind: "user", text, key: "q1" };
    flushSync(() => {
      lab.clearSending();
      lab.setView((v) => ({ ...v, entries: [...v.entries, lab.turn[0]!, entry], total: v.total + 2 }));
      lab.setSteers([]);
    });
    await lab.sleep(300);
    lab.atMost("as both are stored", Math.abs(apart() - was), lab.hold);
  },
});
