// The scroll lab's scenarios about a turn at work and the moment it is over (components/TurnWork.tsx): at work it only
// grows, over it folds, and neither moves what its reader looks at. What a person opened stays open.
import type { ProjectedEntry } from "../../../../src/protocol.ts";
import type { LiveTurn } from "../../../../src/shared/live-turn.ts";
import { toolStepOf } from "../../../../src/shared/tool-step.ts";
import type { ConversationView } from "../clientTypes.ts";
import { asServed } from "./fixture.ts";
import { liveTurn, type Step, turnSteps } from "./turnSteps.ts";

interface Lab {
  readonly history: ProjectedEntry[];
  readonly mount: (entries: ProjectedEntry[]) => Promise<void>;
  readonly unmount: () => Promise<void>;
  readonly apply: (change: (view: ConversationView) => ConversationView) => Promise<unknown>;
  readonly entries: () => readonly ProjectedEntry[];
  readonly readerScroll: (dy: number) => Promise<void>;
  readonly snap: (name: string) => Promise<void>;
  readonly sleep: (ms: number) => Promise<unknown>;
  readonly frame: () => Promise<unknown>;
  readonly box: () => HTMLElement;
  readonly dist: () => number;
  /** What the scenario measured, for the report. */
  readonly note: (info: unknown) => void;
  readonly truthy: (name: string, ok: boolean, detail?: string) => void;
  readonly atMost: (name: string, value: number, limit: number) => void;
  readonly hold: number;
}

const FIRST = "I'll look at how the list keeps its place.";
const SECOND = "The estimate is off by one row. I'll correct it and run the tests.";
const ANSWER = "It no longer jumps.";

/** What is done for each thing said. */
const SHORT: readonly (readonly [said: string, ...steps: string[]])[] = [
  [FIRST, "read the layout", "read the list", "find the callers", "read the history of it", "measure a row"],
  [SECOND, "correct the estimate", "correct its test", "run the tests", "run the scroll tests"],
];
/** As long as a person's longest: 47 things said, 150 steps. */
const LONG: typeof SHORT = Array.from({ length: 47 }, (_, i) => [
  `Part ${i + 1} of the list keeps its place.`,
  ...Array.from({ length: i < 9 ? 4 : 3 }, (_, n) => `look at part ${i + 1}, side ${n + 1}`),
]);

/** A message, what is said with the steps under each, and the answer. */
function workingTurn(after: ProjectedEntry, parts = SHORT, answer = ANSWER): ProjectedEntry[] {
  let seq = after.seq;
  let at = Date.now();
  const base = () => {
    seq += 1;
    at += 1500;
    return { seq, id: `lab-${seq}`, timestamp: at };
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
  out.push({ ...base(), kind: "assistant", parts: [{ type: "text", text: answer }] });
  return asServed(out);
}

/** The same, with a question that was answered before the second thing is said. */
function askingTurn(after: ProjectedEntry): ProjectedEntry[] {
  const turn = workingTurn(after);
  const next = turn.findIndex((entry) => entry.kind === "assistant" && entry.parts.some((part) => part.type === "text" && part.text === SECOND));
  const questions = [
    {
      id: "ask-0",
      callId: "ask",
      index: 0,
      kind: "decision" as const,
      header: "Rows",
      question: "Measure every row?",
      options: ["Yes", "No"].map((title) => ({ id: title, title })),
      multiSelect: false,
    },
  ];
  const args = { questions };
  const asked: ProjectedEntry[] = [
    {
      seq: 0,
      id: "asks",
      kind: "assistant",
      parts: [{ type: "tool_call", callId: "ask", name: "ask_user", args, questions, step: toolStepOf("ask_user", args) }],
    },
    {
      seq: 0,
      id: "asked",
      kind: "tool_result",
      callId: "ask",
      toolName: "ask_user",
      isError: false,
      output: "Yes",
      answers: [{ header: "Rows", question: "Measure every row?", answer: "Yes" }],
    },
  ];
  const first = turn[0]!;
  return asServed(
    [...turn.slice(0, next), ...asked, ...turn.slice(next)].map((entry, i) => ({ ...entry, seq: first.seq + i, timestamp: (first.timestamp ?? 0) + i * 1500 })),
  );
}

export const workingScenarios = (lab: Lab): Record<string, () => Promise<unknown>> => {
  const { readerScroll, sleep, frame, box, truthy, atMost } = lab;
  const turn = () => [...box().querySelectorAll<HTMLElement>("article[data-ui-message]")].at(-1)!;
  const head = () => turn().querySelector<HTMLElement>("[data-turn-head]")!;
  /** To be seen: not folded away. */
  const shows = (el: Element) => !el.closest("[inert]");
  const lines = () => [...turn().querySelectorAll<HTMLElement>("[data-step-line]")].filter(shows);
  const line = () => lines().at(-1)!;
  const said = (text: string) => [...turn().querySelectorAll<HTMLElement>("p")].find((p) => p.textContent === text && shows(p));
  const top = (el: Element | undefined) => (el?.isConnected ? el.getBoundingClientRect().top : Number.NaN);
  const max = (values: readonly number[]) => values.reduce((a, b) => Math.max(a, Number.isNaN(b) ? Number.POSITIVE_INFINITY : b), 0);
  const isOpen = (el: Element | undefined) => el?.getAttribute("aria-expanded") === "true";

  /** The turn as the host streams it; `until` its nth result, and `then` the rest. */
  const begin = async (turnOf = workingTurn) => {
    await lab.mount(lab.history);
    const entries = turnOf(lab.history.at(-1)!);
    const steps = turnSteps(entries);
    const run = async (some: readonly Step[], each?: (step: Step) => Promise<void> | void) => {
      for (const step of some) {
        await lab.apply(step.f);
        await each?.(step);
      }
    };
    /** How many steps there are up to the one of this tag, the nth from `after` on. */
    const at = (tag: string, after = 0) => steps.findIndex((step, i) => i >= after && step.tags.includes(tag)) + 1;
    return { entries, steps, run, at };
  };
  /** How far `of` went from where it was, in any frame of `act` and the `ms` after it, as it is drawn. */
  const moved = async (of: () => number, ms: number, act: () => unknown = () => {}) => {
    const was = of();
    const far: number[] = [];
    await act();
    for (const end = performance.now() + ms; performance.now() < end; ) {
      await frame();
      // What keeps the bottom does so after the animations of a frame have moved on.
      await sleep(0);
      far.push(Math.abs(of() - was));
    }
    return max(far);
  };
  const texts = () => lines().map((each) => each.textContent);

  return {
    /** At work nothing said goes away or moves within the turn, and every letter of it shows as it comes. */
    async workOnlyGrows() {
      const { steps, run } = await begin();
      const seen: string[] = [];
      const lost: string[] = [];
      const places = new Map<string, number>();
      const shifts: number[] = [];
      let before = 0;
      const shrank: number[] = [];
      await run(steps.slice(0, -2), (step) => {
        const start = turn()?.getBoundingClientRect().top ?? 0;
        for (const words of [FIRST, SECOND, ANSWER]) {
          const el = said(words);
          if (!el) {
            if (seen.includes(words)) lost.push(`${words} at ${step.tags}`);
            continue;
          }
          seen.push(words);
          const at = top(el) - start;
          shifts.push(Math.abs(at - (places.get(words) ?? at)));
          places.set(words, at);
        }
        if (step.tags.includes("user")) return;
        const { height } = turn().getBoundingClientRect();
        shrank.push(before - height);
        before = height;
      });
      truthy("nothing said goes away", lost.length === 0 && new Set(seen).size === 3, lost.join(" | "));
      atMost("nothing said moves in the turn", max(shifts), 0);
      atMost("the turn never gets lower", max(shrank), 1);
      truthy("one line under each", lines().length === 2, texts().join(" | "));
      await lab.snap("work-grown");
    },

    /** A step that comes, ends or is thought about changes the words of one line: nothing gets higher, nothing moves. */
    async stepsChangeInPlace() {
      const { steps, run, at } = await begin();
      await run(steps.slice(0, at("result:6")));
      await sleep(400);
      const { height } = turn().getBoundingClientRect();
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
      const thought = at("thinking:40", at("result:7"));
      await run(steps.slice(at("result:7"), thought), look);
      await sleep(900);
      look();
      truthy("it says that it thinks", /^(Thinking|思考中)$/.test(line().textContent), line().textContent);
      await lab.snap("work-thinks");
      await run(steps.slice(thought, at("result:9")), look);
      await lab.snap("work-steps");
      truthy("the line said several steps", seen.size >= 4, [...seen].join(" | "));
      truthy("one line under each thing said", lines().length === 2, texts().join(" | "));
      atMost("the turn is as high all along", max(heights), 0);
      atMost("what one reads stays", max(words), 0);
    },

    /** No line is ever empty: words being written have none under them, nor has the answer. */
    async noLineIsEmpty() {
      const { steps, run, at } = await begin();
      const empty: string[] = [];
      const look = (step?: Step) => {
        for (const each of lines()) if (!each.textContent?.trim()) empty.push(`${step?.tags}`);
      };
      const written = at("answer:100", at("result:5"));
      await run(steps.slice(0, written), look);
      await sleep(1200);
      truthy("while it writes there is none under the words", lines().length === 1 && said(SECOND) !== undefined, texts().join(" | "));
      await run(steps.slice(written, written + 1), look);
      truthy("as it writes what to do, the line names it", lines().length === 2 && /correct the estimate/.test(line().textContent), texts().join(" | "));
      await run(steps.slice(written + 1, -1), look);
      await sleep(1200);
      look();
      truthy("none under the answer", (said(ANSWER)?.getBoundingClientRect().top ?? 0) > max(lines().map(top)), texts().join(" | "));
      truthy("no line was empty", empty.length === 0, empty.join(", "));
    },

    /** At the bottom as the turn is over: what it did goes into its head, and the answer does not move by a pixel. */
    async foldsUnderTheReader() {
      const long = `${ANSWER}\n\n${"The row is measured before it is placed, so what stands above it can grow. ".repeat(4)}`;
      const { steps, run } = await begin((after) => workingTurn(after, LONG, long));
      await run(steps.slice(0, -2));
      await sleep(500);
      const before = turn().getBoundingClientRect().height;
      const answer = said(ANSWER)!;
      const drift = await moved(
        () => top(answer),
        900,
        () => run(steps.slice(-2)),
      );
      const after = turn().getBoundingClientRect().height;
      await lab.snap("work-folded");
      lab.note({ steps: 150, said: 47, heightBefore: Math.round(before), heightAfter: Math.round(after), answerMovedBy: drift });
      atMost("the answer stays", drift, lab.hold);
      atMost("at the bottom", lab.dist(), 2);
      truthy("the rest is in the head", lines().length === 0 && after < before / 4 && /\d/.test(head().textContent), `${before} -> ${after}`);

      // Opened again it is what it was, and the head stays where it was pressed.
      const closed = top(head());
      head().click();
      await sleep(700);
      atMost("the head stays under the pointer", Math.abs(top(head()) - closed), lab.hold);
      truthy(
        "all that was said is there",
        LONG.every(([words]) => said(words) !== undefined),
        "",
      );
      truthy("with a line under each", lines().length === LONG.length, `${lines().length}`);
      await lab.snap("work-opened-again");
    },

    /** Scrolled up in the turn as it ends: it stays as it is, what one reads does not move, and it folds once they are down. */
    async readerKeepsItOpen() {
      const { steps, run } = await begin((after) => workingTurn(after, LONG));
      await run(steps.slice(0, -2));
      await sleep(300);
      await readerScroll(-900);
      const read = [...turn().querySelectorAll<HTMLElement>("p")].find((p) => top(p) > box().getBoundingClientRect().top + 40)!;
      const count = lines().length;
      const drift = await moved(
        () => top(read),
        900,
        () => run(steps.slice(-2)),
      );
      atMost("the row they read stays", drift, lab.hold);
      truthy("nothing folded", lines().length === count && shows(read), `${count} -> ${lines().length}`);
      await readerScroll(3000);
      const answer = said(ANSWER)!;
      await sleep(100);
      const there = top(answer);
      await sleep(900);
      atMost("down again, it folds and the answer stays", Math.abs(top(answer) - there), lab.hold);
      truthy("it folded", lines().length === 0, `${lines().length}`);
      lab.note({ readMovedBy: drift, answerMovedBy: Math.abs(top(answer) - there) });
    },

    /**
     * Words, steps and the card that was answered between them stand at one edge and as far from each other. Opened after
     * it is over, they stand behind one line from the first of them to the last, which no card breaks; the answer does not.
     */
    async openedIsBehindOneLine() {
      const { steps, run } = await begin(askingTurn);
      const left = (el: Element | undefined) => el?.getBoundingClientRect().left ?? Number.NaN;
      const words = () => [FIRST, SECOND].map(said);
      const edges = () => [...words(), ...lines()].map(left);
      const spread = (values: readonly number[]) => max(values.map((value) => Math.abs(value - values[0]!)));
      const rooms = (rows: readonly (Element | undefined)[]) =>
        rows.slice(1).map((row, i) => top(row) - (rows[i]?.getBoundingClientRect().bottom ?? Number.NaN));
      const card = () => turn().querySelector("[data-turn-card] > *") ?? undefined;
      const rows = () => [words()[0], lines()[0], card(), words()[1], lines()[1]];
      const railed = () => [...turn().querySelectorAll("[data-turn-railed]")].filter((row) => shows(row) && row.getBoundingClientRect().height > 0);

      await run(steps.slice(0, -2));
      await sleep(400);
      atMost("one edge at work", spread([...edges(), left(head())]), 0);
      atMost("the same room between all at work", max(rooms(rows()).map((room) => Math.abs(room - 8))), 0);
      truthy("no line down the side at work", railed().length === 0, `${railed().length}`);
      await run(steps.slice(-2));
      await sleep(900);
      head().click();
      await sleep(900);
      await lab.snap("work-behind-a-line");
      atMost("one edge behind the line", spread(edges()), 0);
      atMost("the same room between all", max(rooms(rows()).map((room) => Math.abs(room - 8))), 0);
      atMost("the answer and the line are at the edge of the head", spread([left(head()), left(said(ANSWER)), ...railed().map(left)]), 0);
      truthy("the card is behind it too", railed().length === 3, `${railed().length}`);
      atMost("no break in it", max(rooms(railed()).map(Math.abs)), 0.1);
      atMost("it begins with the first words", Math.abs(top(railed()[0]) - top(words()[0])), 0);
      truthy("it ends before the answer", railed().at(-1)!.getBoundingClientRect().bottom < top(said(ANSWER)), "");
      lines()[0]!.click();
      await sleep(400);
      atMost("steps are closer to each other and to their line", max(rooms(lines().slice(0, 4)).map((room) => Math.abs(room - 4))), 0);
      // As it closes, the rows that go keep the line and the room they had.
      const margins = () => [...turn().querySelectorAll("[data-turn-group] > * > [data-turn-railed]")].map((row) => getComputedStyle(row).marginTop);
      const was = margins().join();
      head().click();
      await frame();
      await frame();
      truthy("nothing opens in it as it closes", margins().join() === was, `${was} -> ${margins().join()}`);
    },

    /** Left while it was kept open, and opened again: folded, as any turn that is over. */
    async foldedWhenOpenedAgain() {
      const { steps, run } = await begin();
      await run(steps.slice(0, -2));
      await readerScroll(-100);
      await run(steps.slice(-2));
      await sleep(500);
      truthy("kept open", lines().length === 2, `${lines().length}`);
      const entries = [...lab.entries()];
      await lab.unmount();
      await lab.mount(entries);
      truthy("folded", lines().length === 0 && said(ANSWER) !== undefined, texts().join(" | "));
    },

    /** Stopped, the latest turn stays as it was: it folds as its person goes on. */
    async stoppedStaysUntilTheNext() {
      const { entries, steps, run, at } = await begin();
      await run(steps.slice(0, at("result:7")));
      const last = entries.at(-1)!;
      const stop: ProjectedEntry = {
        seq: last.seq,
        id: "stopped",
        turn: entries[0]!.id,
        kind: "assistant",
        parts: [],
        stop: { kind: "aborted" },
        turnMs: 9000,
      };
      const place = await moved(
        () => top(said(SECOND)) - top(head()),
        700,
        () => lab.apply((v) => ({ ...v, entries: [...v.entries, stop], total: v.total + 1, turn: undefined })),
      );
      await lab.snap("work-stopped");
      atMost("nothing in it moves", place, 0);
      truthy("all of it stands", lines().length === 2 && /9/.test(head().textContent), `${texts().join(" | ")} ${head().textContent}`);
      const row = turn();
      const next: ProjectedEntry = { seq: last.seq + 1, id: "next", turn: "next", kind: "user", text: "Go on." };
      await lab.apply((v) => ({ ...v, entries: [...v.entries, next], total: v.total + 1, turn: liveTurn({ is: "thinking" }, { id: "next" }) }));
      await sleep(900);
      truthy("then it folds", [...row.querySelectorAll("[data-step-line]")].filter(shows).length === 0, "");
    },

    /** Woken by something nobody is shown: what it says then is a turn of its own, with its own time, and the one before stays. */
    async wokenUnseen() {
      const { entries, steps, run } = await begin();
      await run(steps);
      const before = turn();
      const last = entries.at(-1)!;
      const at = Date.now() + 7_200_000;
      const woken = asServed([
        ...entries,
        { seq: last.seq + 1, id: "woken", timestamp: at, kind: "hidden", begins: true },
        { seq: last.seq + 2, id: "later", timestamp: at + 3000, kind: "assistant", parts: [{ type: "text", text: "You are signed in." }] },
      ]).slice(-2);
      await lab.apply((v) => ({ ...v, entries: [...v.entries, ...woken], total: v.total + 2 }));
      await sleep(600);
      await lab.snap("work-woken-unseen");
      truthy("it is not the turn before", turn() !== before && !before.textContent.includes("You are signed in."), turn().textContent);
      truthy("that one is as it was", before.isConnected && before.textContent.includes(ANSWER), before.textContent);
    },

    /** A line opened at work stays open through the next steps, the next thing said, the end, and when one comes back. */
    async openedStepStaysOpen() {
      const { steps, run, at } = await begin();
      await run(steps.slice(0, at("stored")));
      const opened = line();
      const words = opened.textContent;
      opened.click();
      await sleep(300);
      truthy("it opened", isOpen(opened) && turn().textContent.includes("./read-the-layout.sh"), `${words}`);
      const body = [...turn().querySelectorAll("pre")].find(shows)!;
      await run(steps.slice(at("stored"), at("result:3")));
      truthy("its details are the same ones", body.isConnected && shows(body), "");
      truthy("the steps after it are in the list", isOpen(opened) && lines().length === 4, texts().join(" | "));
      await lab.snap("work-opened-step");
      await run(steps.slice(at("result:3"), -1));
      truthy("open after the next thing said", isOpen(opened) && body.isConnected, "");
      await run(steps.slice(-1));
      await readerScroll(3000);
      await sleep(800);
      truthy("folded", lines().length === 0, texts().join(" | "));
      head().click();
      await sleep(700);
      truthy(
        "open in the head when the turn is over",
        lines().some((each) => isOpen(each)),
        texts().join(" | "),
      );
      const entries = [...lab.entries()];
      await lab.unmount();
      await lab.mount(entries);
      truthy("open when one comes back", isOpen(head()) && lines().some((each) => isOpen(each)), `${isOpen(head())} ${texts().join(" | ")}`);
      await lab.snap("work-opened-step-over");
    },

    /** A step opened below what is read gets a line of its own over it as the next one comes: not a pixel of that is above. */
    async openedStepBelowTheReader() {
      const { steps, run, at } = await begin();
      await run(steps.slice(0, at("stored")));
      const opened = line();
      opened.click();
      await sleep(400);
      await readerScroll(-2500);
      await sleep(300);
      const view = box().getBoundingClientRect();
      const read = [...box().querySelectorAll<HTMLElement>("p")].find((p) => p.getBoundingClientRect().top > view.top + 80)!;
      truthy("it is out of view", opened.getBoundingClientRect().top > view.bottom, "");
      const place = await moved(
        () => read.getBoundingClientRect().top,
        300,
        () => run(steps.slice(at("stored"), at("result:3"))),
      );
      atMost("what is read stays", place, lab.hold);
    },

    /** Opened before its message is stored, when the turn has no id yet: it gets one, its message and its first step come, and
     *  what was opened stays the same element, open. */
    async openedBeforeItIsStored() {
      const { steps, run, at } = await begin();
      const part = { type: "thinking" as const, id: "first", text: "First the layout. " };
      const thinks = (text: string): LiveTurn => liveTurn({ is: "thinking", part: part.id }, { answer: { at: 0, parts: [{ ...part, text }] } });
      await lab.apply((v) => ({ ...v, turn: thinks(part.text) }));
      await sleep(700);
      const row = turn();
      line().click();
      await sleep(300);
      const thought = () => turn().querySelector<HTMLElement>("[data-live-thought]");
      const opened = thought();
      truthy("it opened", opened !== null, texts().join(" | "));
      await lab.apply((v) => ({ ...v, turn: thinks(part.text.repeat(2)) }));
      const [stored, ...rest] = steps;
      await lab.apply((v) => {
        const next = stored!.f(v);
        return { ...next, turn: { ...thinks(part.text.repeat(3)), id: next.turn!.id! } };
      });
      await sleep(500);
      truthy("open as it gets its id", opened!.isConnected && thought() === opened && turn() === row, "");
      await run(rest.slice(0, at("thinking:100") - 1));
      truthy("and as the thought goes on", thought() === opened, "");
      await run(rest.slice(at("thinking:100") - 1, at("stored") - 1));
      await sleep(300);
      line().click();
      await sleep(300);
      const step = line();
      truthy("its first step opens", isOpen(step), texts().join(" | "));
      await run(rest.slice(at("stored") - 1, at("result:3") - 1));
      truthy("and stays open", isOpen(step) && step.isConnected, texts().join(" | "));
    },

    /** The line of a step says that the agent thinks: who opens that opens the thought, and not the step before it too. */
    async openedThoughtAfterAStep() {
      const { steps, run, at } = await begin();
      await run(steps.slice(0, at("result:1")));
      await run(steps.slice(at("result:1"), steps.findIndex(({ tags }, i) => i > at("result:1") && tags.includes("thinking:40")) + 1));
      await sleep(700);
      truthy("it says that it thinks", turn().querySelector("[data-live-thought]") === null && line().textContent.length > 0, line().textContent);
      line().click();
      await sleep(400);
      truthy("the thought is open", turn().querySelector("[data-live-thought]") !== null, texts().join(" | "));
      truthy("the step before it is not", ![...turn().querySelectorAll("pre")].some(shows), "");
    },

    /** The thought opened before anything is stored: it follows the newest words, closes once it is over, and one who
     *  scrolled back in it keeps it, also as the first message is stored. */
    async openedThought() {
      const thought = `${"First the layout, then the list, then who calls it. ".repeat(40)}`;
      const withThought = (after: ProjectedEntry) =>
        workingTurn(after).map((entry, i) =>
          i === 1 && entry.kind === "assistant" ? { ...entry, parts: entry.parts.map((p) => (p.type === "thinking" ? { ...p, text: thought } : p)) } : entry,
        );
      for (const reads of [false, true]) {
        await lab.unmount();
        const { steps, run, at } = await begin(withThought);
        await run(steps.slice(0, at("thinking:40")));
        await sleep(700);
        line().click();
        await sleep(300);
        const live = () => turn().querySelector<HTMLElement>("[data-live-thought]");
        truthy("it is open at its end", live() !== null && live()!.scrollHeight - live()!.clientHeight - live()!.scrollTop < 2, "");
        await run(steps.slice(at("thinking:40"), at("thinking:100")));
        atMost("and follows what comes", live()!.scrollHeight - live()!.clientHeight - live()!.scrollTop, 2);
        atMost("with the conversation at its bottom", lab.dist(), 2);
        await lab.snap("work-thought-open");
        if (!reads) {
          await run(steps.slice(at("thinking:100"), at("result:1")));
          await sleep(300);
          truthy("over, it closes by itself", live() === null, "");
          continue;
        }
        live()!.scrollTop = 30;
        await sleep(100);
        const box = live()!;
        const place = await moved(
          () => box.scrollTop,
          300,
          () => run(steps.slice(at("thinking:100"), at("result:2"))),
        );
        truthy("who reads in it keeps it", live() === box && box.isConnected, "");
        atMost("at what they read", place, 0);
        box.scrollTop = box.scrollHeight;
        await sleep(200);
        truthy("until they are at its end", live() === null, "");
      }
      // Selected in, it stays until nothing is; closed in the middle of reading, the conversation goes on at its bottom.
      for (const how of ["selected", "closed"] as const) {
        await lab.unmount();
        const { steps, run, at } = await begin(withThought);
        await run(steps.slice(0, at("thinking:100")));
        await sleep(700);
        line().click();
        await sleep(300);
        const live = () => turn().querySelector<HTMLElement>("[data-live-thought]");
        const selection = document.getSelection()!;
        if (how === "selected") selection.selectAllChildren(live()!);
        else live()!.scrollTop = 30;
        await sleep(100);
        if (how === "closed") line().click();
        await run(steps.slice(at("thinking:100"), at("result:2")));
        if (how === "selected") {
          truthy("what is selected in it stays", live() !== null, "");
          selection.removeAllRanges();
        }
        await sleep(300);
        truthy(`${how}: closed by now`, live() === null, "");
        if (how === "closed") atMost("closed: the conversation is at its bottom", lab.dist(), 2);
      }
    },

    /** From the keyboard: the focus stays on the line while its words change. */
    async focusStaysOnTheStep() {
      const { steps, run, at } = await begin();
      await run(steps.slice(0, at("result:7")));
      const focused = line();
      const words = focused.textContent;
      focused.focus();
      const seen = new Set<string | null>();
      let kept = true;
      await run(steps.slice(at("result:7"), at("result:9")), () => {
        seen.add(line().textContent);
        kept &&= document.activeElement === line() && line() === focused;
      });
      truthy("the same line says the next step", kept && seen.size > 1, `${words} | ${[...seen].join(" | ")}`);
    },
  };
};
