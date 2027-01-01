// The scroll lab's scenarios about a turn at work (components/TurnWork.tsx): its steps change in place, its head opens over
// what one reads, and what a person opened stays open.
import type { ProjectedEntry } from "../../../../src/protocol.ts";
import { toolStepOf } from "../../../../src/shared/tool-step.ts";
import type { ConversationView } from "../clientTypes.ts";
import { type Step, turnSteps } from "./turnSteps.ts";

interface Lab {
  readonly history: ProjectedEntry[];
  readonly mount: (entries: ProjectedEntry[]) => Promise<void>;
  readonly unmount: () => Promise<void>;
  readonly apply: (change: (view: ConversationView) => ConversationView) => Promise<unknown>;
  readonly entries: () => readonly ProjectedEntry[];
  /** The lab's own turn from the message on, what is to be done at which of its moments. */
  readonly watch: (at: Record<string, () => Promise<void>>) => Promise<void>;
  readonly readerScroll: (dy: number) => Promise<void>;
  readonly rows: () => HTMLElement[];
  readonly topOf: (el: Element | null) => number | null;
  readonly driftOf: (was: { readonly id: string; readonly off: number }) => number;
  readonly snap: (name: string) => Promise<void>;
  readonly sleep: (ms: number) => Promise<unknown>;
  readonly frame: () => Promise<unknown>;
  readonly box: () => HTMLElement;
  readonly truthy: (name: string, ok: boolean, detail?: string) => void;
  readonly atMost: (name: string, value: number, limit: number) => void;
  readonly hold: number;
}

const FIRST = "I'll look at how the list keeps its place.";
const SECOND = "The estimate is off by one row. I'll correct it and run the tests.";

const ANSWER = "It no longer jumps.";
const LAST = "All of them pass. One more look at the whole.";

/** What is done for each thing said. */
const SHORT: readonly (readonly [said: string, ...steps: string[]])[] = [
  [FIRST, "read the layout", "read the list", "find the callers", "read the history of it", "measure a row"],
  [SECOND, "correct the estimate", "correct its test", "run the tests", "run the scroll tests"],
];
/** So much that it scrolls under the head. */
const LONG: typeof SHORT = [
  ...Array.from({ length: 12 }, (_, i) => [`Part ${i + 1} of the list keeps its place.`, `read part ${i + 1}`, `measure part ${i + 1}`] as const),
  [LAST, "look at the whole"],
];

/** A message, what is said with the steps under each, and the answer. */
function workingTurn(after: ProjectedEntry, parts = SHORT): ProjectedEntry[] {
  let seq = after.seq;
  const base = () => {
    seq += 1;
    return { seq, id: `lab-${seq}`, timestamp: Date.now() };
  };
  const out: ProjectedEntry[] = [{ ...base(), kind: "user", text: "Why does it jump?" }];
  const call = (words: string, said?: string) => {
    const args = { command: `./${words.replaceAll(" ", "-")}.sh`, description: words };
    const callId = `work-${seq}`;
    out.push({
      ...base(),
      kind: "assistant",
      parts: [
        { type: "thinking", text: `Now ${words}: it says whether the row is measured before it is placed.` },
        ...(said ? [{ type: "text" as const, text: said }] : []),
        { type: "tool_call", callId, name: "bash", args, step: toolStepOf("bash", args) },
      ],
    });
    out.push({ ...base(), kind: "tool_result", callId, toolName: "bash", isError: false, output: `done: ${words}` });
  };
  for (const [words, ...steps] of parts) for (const [i, step] of steps.entries()) call(step, i === 0 ? words : undefined);
  out.push({ ...base(), kind: "assistant", parts: [{ type: "text", text: ANSWER }] });
  return out;
}

export const workingScenarios = (lab: Lab): Record<string, () => Promise<unknown>> => {
  const { readerScroll, rows, topOf, driftOf, sleep, frame, box, truthy, atMost } = lab;
  const turn = () => box().querySelector<HTMLElement>('[data-active="true"]')!;
  const head = () => [...box().querySelectorAll<HTMLElement>("[data-turn-head]")].at(-1)!;
  /** The lines to be seen: none of those folded away. */
  const lines = () => [...head().parentElement!.querySelectorAll<HTMLElement>("[data-step-line]")].filter((line) => !line.closest("[inert]"));
  const line = () => lines().at(-1)!;
  const said = (text: string) => [...box().querySelectorAll<HTMLElement>("p")].find((p) => p.textContent === text && !p.closest("[inert]"));
  const top = (el: Element | undefined) => (el ? el.getBoundingClientRect().top : Number.NaN);
  const max = (values: readonly number[]) => values.reduce((a, b) => Math.max(a, Number.isNaN(b) ? Number.POSITIVE_INFINITY : b), 0);

  /** The turn as the host streams it; `until` its nth result, and `then` the rest. */
  const begin = async (turnOf = workingTurn) => {
    await lab.mount(lab.history);
    const steps = turnSteps(turnOf(lab.history.at(-1)!));
    const run = async (some: readonly Step[], each?: (step: Step) => Promise<void> | void) => {
      for (const step of some) {
        await lab.apply(step.f);
        await each?.(step);
      }
    };
    const at = (tag: string) => steps.findIndex((step) => step.tags.includes(tag)) + 1;
    return { steps, run, at };
  };
  /** How far `of` went from where it was, in any frame of the next `ms`. */
  const moved = async (of: () => number, ms: number) => {
    const was = of();
    const far: number[] = [];
    for (const end = performance.now() + ms; performance.now() < end; ) {
      await frame();
      // As it is drawn: what keeps the bottom does so after the animations of a frame have moved on.
      await sleep(0);
      far.push(Math.abs(of() - was));
    }
    return max(far);
  };

  return {
    /** Scrolled up a little, watching the turn at work, when the answer starts: its line goes below the reader's place. */
    async watchingStepsClose() {
      let prev: { id: string; off: number } | undefined;
      let hadStep = false;
      const drifts: Record<string, number> = {};
      await lab.watch({
        "last-result": async () => {
          await readerScroll(-60);
          const head = topOf(rows().at(-1)!.querySelector("[data-turn-head]"));
          hadStep = head !== null && head > 0 && head < box().clientHeight;
          const all = rows();
          const p = all.at(-2)!;
          prev = { id: p.getAttribute("data-row-id")!, off: topOf(p)! };
        },
        "answer:15": async () => {
          await sleep(300);
          if (prev) drifts.answerStarts = driftOf(prev);
          await lab.snap("steps-closed");
        },
        settle: async () => {
          if (prev) drifts.settled = driftOf(prev);
        },
      });
      truthy("the turn was on screen", hadStep);
      atMost("nothing above moves as they close", drifts.answerStarts ?? Number.POSITIVE_INFINITY, lab.hold);
      atMost("nothing above moves as the turn folds", drifts.settled ?? Number.POSITIVE_INFINITY, lab.hold);
    },

    /** Closed, a step that comes, ends or is thought about changes the words of one line: nothing gets higher, nothing moves. */
    async stepsChangeInPlace() {
      const { steps, run, at } = await begin();
      await run(steps.slice(0, at("result:6")));
      await sleep(400);
      const height = turn().getBoundingClientRect().height;
      const wordsAt = top(said(SECOND));
      const seen = new Set<string>();
      const heights: number[] = [];
      const words: number[] = [];
      const look = () => {
        seen.add(line()?.textContent ?? "");
        heights.push(Math.abs(turn().getBoundingClientRect().height - height));
        words.push(Math.abs(top(said(SECOND)) - wordsAt));
      };
      await run(steps.slice(at("result:6"), at("result:7")), look);
      // The next thought, for so long that the line says it.
      const thought = steps.findIndex((step, i) => i >= at("result:7") && step.tags[0] === "thinking:40");
      await run(steps.slice(at("result:7"), thought + 1), look);
      await sleep(3200);
      look();
      await lab.snap("work-thinks");
      await run(steps.slice(thought + 1, at("result:9")), look);
      await lab.snap("work-closed");
      truthy("the line said several steps", seen.size >= 4, [...seen].join(" | "));
      truthy("one line shows", lines().length === 1, `${lines().length}`);
      atMost("the turn is as high all along", max(heights), 0);
      atMost("what one reads stays", max(words), 0);
    },

    /** The open list scrolls and one has scrolled back in it, when the next thing is said: between the two is the room
     *  there is between any two things said, and no more. */
    async openListMeetsTheNextWords() {
      const { steps, run, at } = await begin((after) => workingTurn(after, LONG));
      await run(steps.slice(0, at("result:24")));
      await sleep(300);
      head().click();
      await sleep(700);
      const list = () => turn().querySelector<HTMLElement>("[data-turn-steps]")!;
      const between = [...list().firstElementChild!.children].map((group) => group.getBoundingClientRect());
      const usual = between[1]!.top - between[0]!.bottom;
      truthy("it scrolls", list().scrollHeight > list().clientHeight + 100, `${list().scrollHeight} in ${list().clientHeight}`);
      // At its end it follows the turn, but not what one opens there: that opens down from where it was pressed.
      const last = [...list().querySelectorAll<HTMLElement>("[data-step-line]")].at(-1)!;
      const pressedAt = top(last);
      last.click();
      await sleep(300);
      atMost("what opens in the list stays where it was pressed", Math.abs(top(last) - pressedAt), 1);
      truthy("it opened", last.getAttribute("aria-expanded") === "true");
      last.click();
      await sleep(300);
      atMost("closed, the list is at its end again", list().scrollHeight - list().clientHeight - list().scrollTop, 1);
      list().scrollTop -= 90;
      await sleep(300);
      const rooms: number[] = [];
      const look = () => {
        const words = [...turn().querySelectorAll("p")].find((p) => !list().contains(p));
        rooms.push(top(words) - list().getBoundingClientRect().bottom);
      };
      for (const step of steps.slice(at("result:24"), at("result:25"))) {
        await lab.apply(step.f);
        for (let i = 0; i < 4; i += 1) {
          await frame();
          await sleep(0);
          look();
        }
      }
      await sleep(600);
      look();
      await lab.snap("work-long-list");
      truthy("the next words are under the list", top(said(LAST)) > top(list()), "");
      atMost(`the room there is the usual ${usual} px`, max(rooms.map((room) => Math.abs(room - usual))), 1);
    },

    /** No line is ever empty. Words being written have none under them, the answer neither; when nothing comes after them
     *  for two seconds (a long command is being written) the line says that it thinks. */
    async noLineIsEmpty() {
      const { steps, run, at } = await begin();
      const under = () =>
        turn().getBoundingClientRect().bottom -
        Math.max(
          ...[...turn().querySelectorAll("p, [data-step-line]")].filter((el) => !el.closest("[inert]")).map((el) => el.getBoundingClientRect().bottom),
          0,
        );
      const empty: string[] = [];
      const rooms: number[] = [];
      const look = (step?: Step) => {
        for (const each of lines()) if (!each.textContent?.trim()) empty.push(`${step?.tags}`);
        rooms.push(under());
      };
      const written = steps.findIndex((step, i) => i >= at("result:5") && step.tags[0] === "answer:100");
      await run(steps.slice(0, at("result:1")));
      await run(steps.slice(at("result:1"), written + 1), look);
      await sleep(3200);
      look();
      truthy(
        "while it writes there is no line",
        lines().length === 0,
        lines()
          .map((each) => each.textContent)
          .join(" | "),
      );
      // The words are whole, and what comes next is not there yet.
      await lab.apply((v) => ({ ...v, draft: { parts: (v.draft?.parts ?? []).map((part) => (part.type === "text" ? { ...part, done: true } : part)) } }));
      look();
      await sleep(3400);
      look();
      await lab.snap("work-quiet");
      truthy(
        "it says that it thinks",
        lines().length === 1 && /^Thinking for/.test(line().textContent ?? ""),
        lines()
          .map((each) => each.textContent)
          .join(" | "),
      );
      const answered = steps.findIndex((step, i) => i >= at("last-result") && step.tags[0] === "answer:100");
      await run(steps.slice(written + 1, answered + 1), look);
      await sleep(3200);
      look();
      await lab.snap("work-answers");
      truthy(
        "no line under the answer being written",
        lines().length === 0 && said(ANSWER) !== undefined,
        lines()
          .map((each) => each.textContent)
          .join(" | "),
      );
      // All is said, and the turn takes a while to end.
      await run(steps.slice(answered + 1, -1), look);
      await sleep(3400);
      look();
      truthy(
        "nor under the answer when it is whole",
        lines().length === 0 && said(ANSWER) !== undefined,
        lines()
          .map((each) => each.textContent)
          .join(" | "),
      );
      truthy("no line was empty", empty.length === 0, empty.join(", "));
      atMost("the turn ends with its last line", max(rooms), 4);
    },

    /** At the bottom the head opens upwards: the step the turn is on does not move, and the head stays in reach. */
    async openingKeepsTheStep() {
      const { steps, run, at } = await begin();
      await run(steps.slice(0, at("result:8")));
      await sleep(600);
      const place = () => top(line());
      const opening = moved(place, 700);
      head().click();
      atMost("opened: the step stays", await opening, lab.hold);
      await lab.snap("work-open");
      truthy("what was done is there", head().getAttribute("aria-expanded") === "true" && said(FIRST) !== undefined, "");
      atMost("the head is in view", box().getBoundingClientRect().top - top(head()), 0);
      await run(steps.slice(at("result:8"), at("result:9")));
      truthy("it is still open after another step", head().getAttribute("aria-expanded") === "true", "");
      await sleep(300);
      const closing = moved(place, 700);
      head().click();
      atMost("closed: the step stays", await closing, lab.hold);
      truthy("only the latest shows again", said(FIRST) === undefined && lines().length === 1, `${lines().length}`);
    },

    /** A step opened while it was the one at work: it stays open through the next ones, the next thing said and the end,
     *  and when one leaves and comes back. Closed by hand, it goes into the head. */
    async openedStepStaysOpen() {
      const { steps, run, at } = await begin();
      await run(steps.slice(0, at("result:3")));
      await sleep(300);
      const opened = line().textContent;
      line().click();
      await sleep(300);
      const isOpen = () => lines().some((each) => each.textContent === opened && each.getAttribute("aria-expanded") === "true");
      truthy("it opened", isOpen(), `${opened}`);
      await run(steps.slice(at("result:3"), at("result:4")));
      truthy(
        "the next step has a line of its own",
        isOpen() && lines().length === 2,
        lines()
          .map((each) => each.textContent)
          .join(" | "),
      );
      await lab.snap("work-opened-step");
      await run(steps.slice(at("result:4"), at("result:7")));
      truthy("open after the next thing said", isOpen(), "");
      await run(steps.slice(at("result:7")));
      await sleep(500);
      truthy("open when the turn is over", isOpen(), "");
      const entries = [...lab.entries()];
      await lab.unmount();
      await lab.mount(entries);
      truthy("open when one comes back", isOpen(), "");
      await lab.snap("work-opened-step-over");
      lines()
        .find((each) => each.textContent === opened)
        ?.click();
      await sleep(400);
      truthy("closed, it is in the head", lines().length === 0, `${lines().length}`);
    },

    /** From the keyboard: the focus stays on the line of the step while its words change, and on what it opened. */
    async focusStaysOnTheStep() {
      const { steps, run, at } = await begin();
      await run(steps.slice(0, at("result:7")));
      const focused = line();
      const words = focused.textContent;
      focused.focus();
      const seen = new Set<string | null>();
      let kept = true;
      await run(steps.slice(at("result:7"), at("result:8")), () => {
        seen.add(line().textContent);
        kept &&= document.activeElement === line() && line() === focused;
      });
      truthy("the same line says the next step", kept && seen.size > 1, `${words} | ${[...seen].join(" | ")}`);
      const opened = line().textContent;
      line().click();
      await run(steps.slice(at("result:8"), at("result:9")));
      truthy("the focus is on what it opened", document.activeElement?.textContent === opened, document.activeElement?.textContent ?? "");
    },
  };
};
