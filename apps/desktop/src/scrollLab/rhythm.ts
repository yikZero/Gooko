// The scroll lab's scenarios about the room between messages (views/conversation/rhythm.ts), measured where it is drawn.
import type { ProjectedEntry } from "../../../../src/protocol.ts";

interface Lab {
  readonly mount: (entries: ProjectedEntry[]) => Promise<void>;
  readonly snap: (name: string) => Promise<void>;
  readonly truthy: (name: string, ok: boolean, detail?: string) => void;
  readonly atMost: (name: string, value: number, limit: number) => void;
}

const sent = (seq: number, text: string): ProjectedEntry => ({ seq, id: `lab-${seq}`, timestamp: at(seq), kind: "user", text });

const at = (seq: number) => Date.UTC(2026, 0, 5, 9, 0, seq);

/** What came back from a task, and with `isPair` a routine's finding in the same notice, under it. */
const notice = (seq: number, isPair: boolean): ProjectedEntry => ({
  seq,
  id: `lab-${seq}`,
  timestamp: at(seq),
  kind: "notice",
  notice: {
    kind: "notes",
    count: 1,
    preview: "",
    body: "",
    cards: [
      { kind: "session", conversationId: "s-1", title: "Draw the trip card", state: "done", at: at(seq), reply: "Both are drawn.", preview: "Both are drawn." },
    ],
    line: { label: "results", of: "tasks", count: 1, name: "Draw the trip card" },
    ...(isPair
      ? {
          rest: {
            finding: { title: "Nightly check", text: "Manual run finished" },
            body: "[Routine: Nightly check] Manual run finished",
            preview: "Manual run finished",
            count: 1,
          },
        }
      : {}),
  },
});
const reply = (seq: number, text: string): ProjectedEntry => ({
  seq,
  id: `lab-${seq}`,
  timestamp: at(seq),
  kind: "assistant",
  parts: [{ type: "text", text }],
});

export const rhythmScenarios = ({ mount, snap, truthy, atMost }: Lab): Record<string, () => Promise<unknown>> => ({
  /** Two messages in a row: the time and the buttons shown under the first do not lie on the second. */
  async footerClearsTheNextMessage() {
    await mount([sent(1, "The first."), sent(2, "And one more.")]);
    const [first, second] = document.querySelectorAll<HTMLElement>("[data-ui-message]");
    const footer = first!.querySelector("time")!.parentElement!;
    atMost("the footer ends above the next message", footer.getBoundingClientRect().bottom - second!.getBoundingClientRect().top, 0);
  },

  /** Two quiet lines of one notice are a pair: closer to each other than to the reply they led to, which has the same
   *  room under one line as under two. */
  async noticeLinesAreAPair() {
    await mount([
      sent(1, "Draw it."),
      reply(2, "I will."),
      notice(3, true),
      reply(4, "Under two lines."),
      sent(5, "And?"),
      notice(6, false),
      reply(7, "Under one line."),
    ]);
    const box = (id: string) => document.querySelector(`[data-item-id="${id}"] button`)!.getBoundingClientRect();
    const words = (text: string) => [...document.querySelectorAll("p")].find((p) => p.textContent === text)!.getBoundingClientRect();
    await snap("notice-lines");
    const [first, second, alone] = [box("lab-3"), box("lab-3:rest"), box("lab-6")];
    const between = second.top - first.bottom;
    const toReply = words("Under two lines.").top - second.bottom;
    atMost("the two stand together", between, 6);
    truthy("the reply stands further off", toReply > between, `${between} between, ${toReply} to the reply`);
    atMost("the same under one line", Math.abs(words("Under one line.").top - alone.bottom - toReply), 0.5);
  },
});
