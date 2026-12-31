// The scroll lab's scenarios about what an agent thought, in the steps of a turn without a conversation around them.
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";
import { toolStepOf } from "../../../../src/shared/tool-step.ts";
import type { GookoClient } from "../client.ts";
import { TurnProcess } from "../components/TurnProcess.tsx";
import type { ProcessStep } from "../turnAssembly.ts";

interface Lab {
  readonly root: Root;
  readonly client: GookoClient;
  readonly sleep: (ms: number) => Promise<unknown>;
  readonly truthy: (name: string, ok: boolean, detail: string) => void;
  readonly atMost: (name: string, value: number, limit: number) => void;
}

const LONG = [
  "First see what `searchTrips` does on **every key**: it sorts all trips and turns each into JSON.",
  "**Two costs**",
  "1. Sorting: 500 trips take about 2 ms.\n2. JSON: each trip carries all its places and notes.",
  "**What could be done**",
  "- Wait for a pause in typing: it feels faster, and the result is as late.\n- Keep the words to look for beside each trip.",
  "The second changes least. It has to follow when a note changes.",
].join("\n\n");
const LAST_WORDS = "when a note changes.";

const command = (key: string, words: string, thought?: string): ProcessStep => {
  const args = { command: words };
  return {
    kind: "tool",
    key,
    id: key,
    name: "bash",
    args,
    label: toolStepOf("bash", args),
    status: "success",
    result: "done",
    ...(thought ? { thought: { text: thought } } : {}),
  };
};

/** Where the words of `el` begin. */
function wordsLeft(el: HTMLElement): number {
  const range = document.createRange();
  range.selectNodeContents(document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()!);
  return range.getBoundingClientRect().left;
}

export const thoughtScenarios = ({ root, client, sleep, truthy, atMost }: Lab): Record<string, () => Promise<unknown>> => {
  const draw = (steps: readonly ProcessStep[], live = false) =>
    flushSync(() =>
      root.render(
        <div style={{ width: 640 }}>
          <TurnProcess client={client} steps={steps} {...(live ? { active: true, autoOpen: true, startedAt: Date.now() } : { durationMs: 52_000 })} />
        </div>,
      ),
    );
  const buttons = () => [...document.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")];
  const turn = () => buttons()[0]!.parentElement!;
  const click = async (button: HTMLElement | undefined) => {
    button?.click();
    await sleep(400);
  };
  /** Whether `words` can be read: in the turn, and not cut away with what a box of it hides. */
  const shows = (words: string) => {
    const walker = document.createTreeWalker(turn(), NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent?.includes(words)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const { bottom } = range.getBoundingClientRect();
      for (let el = node.parentElement; el && el !== turn(); el = el.parentElement)
        if (getComputedStyle(el).overflowY === "hidden" && bottom > el.getBoundingClientRect().bottom + 1) return false;
      return true;
    }
    return false;
  };
  return {
    /** A step opened: why it was done, then what. A long thought leaves the command in sight, and can be read whole. */
    async thoughtBeforeItsCommand() {
      draw([command("a", "node bench.mjs", LONG)]);
      await click(buttons()[0]);
      await click(buttons()[1]);
      const text = turn().textContent;
      truthy("the thought comes before the command", text.indexOf("First see what") < text.lastIndexOf("node bench.mjs"), text);
      truthy("its Markdown is drawn", !/\*\*|`/.test(text) && turn().querySelectorAll("li").length === 4, text);
      truthy("only its beginning shows", shows("First see what") && !shows(LAST_WORDS), text);
      const card = turn().querySelector("pre")!.getBoundingClientRect().top - buttons()[1]!.getBoundingClientRect().bottom;
      atMost("the command is close under the step", card, 200);
      await click(buttons()[2]);
      truthy("a click shows the rest", shows(LAST_WORDS), turn().textContent);
    },

    /** A thought a line or two past the cut shows whole: a button would take as much room as what it hides. */
    async shortThoughtIsWhole() {
      draw([command("a", "node bench.mjs", ["Measure:", "- sorting", "- JSON", "- drawing", "", "Then decide."].join("\n"))]);
      await click(buttons()[0]);
      await click(buttons()[1]);
      truthy("nothing more to open", buttons().length === 2 && shows("Then decide."), turn().textContent);
      const past = turn().querySelector<HTMLElement>(".gooko-thought")!.offsetHeight - 100;
      truthy("it is past the cut, a little", past > 0 && past < 44, `${past}`);
    },

    /** A turn that only thought: one click on its head, and all of it is there. */
    async onlyThoughtOpensWhole() {
      draw([{ kind: "thinking", key: "t", text: LONG }]);
      await click(buttons()[0]);
      truthy("the whole thought shows", shows("First see what") && shows(LAST_WORDS) && buttons().length === 1, turn().textContent);
      truthy("its Markdown is drawn", !/\*\*|`/.test(turn().textContent), turn().textContent);
    },

    /** What is being thought stands in the column of the steps, not where the reply will; and the turn is as high
     *  while it thinks about the next step as while it writes it. */
    async liveThoughtInTheColumn() {
      const thought = { kind: "thinking" as const, key: "t", text: "Now see how long it takes. Then compare.", startedAt: Date.now() };
      draw([command("a", "ls"), { ...thought, streaming: true }], true);
      await sleep(400);
      const line = turn().lastElementChild as HTMLElement;
      truthy("it says what is thought", line.textContent === "Now see how long it takes.", line.textContent);
      atMost("its words begin where the step's do", Math.abs(wordsLeft(line) - wordsLeft(buttons()[1]!)), 0.5);
      const was = turn().getBoundingClientRect().height;
      draw([command("a", "ls"), thought], true);
      await sleep(400);
      atMost("no other height once it is thought through", Math.abs(turn().getBoundingClientRect().height - was), 0);
    },
  };
};
