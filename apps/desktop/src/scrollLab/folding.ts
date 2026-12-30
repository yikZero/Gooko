// The scroll lab's scenarios about long messages above the reader. Whether one is folded is known once it is laid out, so
// it is laid out whole first and then folded, in one frame: what keeps the reader's place has to go by the folded one.
// Without the browser's own scroll anchoring: whether it makes up for this in time differs from page to page.
import type { ProjectedEntry } from "../../../../src/protocol.ts";

interface Place {
  readonly id: string;
  readonly off: number;
}
interface Lab {
  readonly history: readonly ProjectedEntry[];
  readonly mount: (entries: ProjectedEntry[], opts: { readonly total: number; readonly loaded?: boolean }) => Promise<void>;
  readonly unmount: () => Promise<void>;
  /** The whole history is here. */
  readonly arrive: (entries: ProjectedEntry[]) => Promise<void>;
  readonly readerScroll: (dy: number) => Promise<void>;
  readonly sleep: (ms: number) => Promise<unknown>;
  readonly box: () => HTMLElement;
  readonly dist: () => number;
  readonly firstVisible: () => Place;
  readonly driftOf: (was: Place) => number;
  readonly atLeast: (name: string, value: number, limit: number) => void;
  readonly atMost: (name: string, value: number, limit: number) => void;
  readonly hold: number;
}

export const foldingScenarios = (lab: Lab): Record<string, () => Promise<unknown>> => {
  const turns = lab.history.flatMap((entry, at) => (entry.kind === "user" ? [at] : []));
  const lines = (count: number) => Array.from({ length: count }, (_, n) => `${n + 1}. What to look at next`).join("\n");
  // Messages of forty lines, and one of eleven, which is just not folded; and turns that say something at every step.
  const long = lab.history
    .slice(turns.at(-6), turns.at(-2))
    .map((entry, at) => (entry.kind === "user" ? { ...entry, text: lines(at === 0 ? 11 : 40) } : entry));
  const last = lab.history
    .slice(turns.at(-2))
    .map((entry) => (entry.kind === "assistant" ? { ...entry, parts: [{ type: "text" as const, text: `Step ${entry.seq}.` }, ...entry.parts] } : entry));
  const all = [...long, ...last];
  // The page the reader has begins in the middle of a turn.
  const latest = all.slice(all.length - (lab.history.length - turns.at(-1)!) - 2);

  // "Show all" is the one button in words of a message's own.
  const folded = () => lab.box().querySelectorAll("[data-row-id] button[aria-expanded=false]").length;

  const unanchored = () => {
    const rule = document.createElement("style");
    rule.textContent = "[data-chat-scroll] { overflow-anchor: none }";
    document.head.append(rule);
  };

  return {
    /** Read up into a short conversation, and the page before it arrives: it once ended up at the bottom. */
    async longMessagesArriveAbove() {
      unanchored();
      for (const atTop of [false, true]) {
        await lab.unmount();
        await lab.mount([...latest], { total: all.length });
        await lab.readerScroll(atTop ? -(lab.box().scrollTop + 200) : 200 - lab.box().scrollTop);
        const was = lab.firstVisible();
        const answer = lab.box().querySelector("[data-final-answer]");
        await lab.arrive(all);
        await lab.sleep(300);
        lab.atLeast("messages above are folded", folded(), 2);
        lab.atLeast("the answer is the same element", Number(answer?.isConnected ?? false), 1);
        lab.atMost(atTop ? "at the top: the row stays" : "near the top: the row stays", lab.driftOf(was), lab.hold);
      }
    },

    /** Left while reading below long messages, and opened again: on the same row. */
    async returnBelowLongMessages() {
      unanchored();
      await lab.unmount();
      await lab.mount(all, { total: all.length });
      await lab.readerScroll(-250);
      const was = lab.firstVisible();
      lab.atLeast("off the bottom", lab.dist(), 100);
      await lab.unmount();
      await lab.mount([], { total: all.length, loaded: false });
      await lab.arrive(all);
      lab.atMost("on the same row", lab.driftOf(was), lab.hold);
    },
  };
};
