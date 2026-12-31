// The scroll lab's scenarios about one control on its own page, without a conversation around it.
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";
import type { PendingDecision } from "../../../../src/protocol.ts";
import type { GookoClient } from "../client.ts";
import { DecisionCard } from "../components/DecisionCard.tsx";
import { Markdown } from "../components/Markdown.tsx";
import { TurnProcess } from "../components/TurnProcess.tsx";
import { Select } from "../components/ui/Select.tsx";
import { DecisionDrafts, decisionDrafts, type SendAnswers, type Sent } from "../decisionDraft.ts";
import { t } from "../i18n.ts";
import { Composer } from "../views/Composer.tsx";
import { useDecisionDock } from "../views/conversation/useDecisionDock.ts";

interface Lab {
  readonly root: Root;
  readonly client: GookoClient;
  readonly sleep: (ms: number) => Promise<unknown>;
  readonly truthy: (name: string, ok: boolean, detail: string) => void;
  readonly atMost: (name: string, value: number, limit: number) => void;
}

export const controlScenarios = ({ root, client, sleep, truthy, atMost }: Lab): Record<string, () => Promise<unknown>> => ({
  /** Opens a select at the foot of the window (first-run setup's language): the window itself stays where it is. The
   *  list takes focus before it is placed, which pulled the whole page up to it for one frame. */
  async selectAtTheFoot() {
    const options = ["a", "b", "c"].map((value) => ({ value, label: value }));
    flushSync(() =>
      root.render(
        <div style={{ display: "flex", height: "100%", alignItems: "flex-end" }}>
          <Select options={options} value="b" onChange={() => {}} aria-label="lab" />
        </div>,
      ),
    );
    await sleep(300);
    let moved = 0;
    const onScroll = (event: Event) => {
      if (event.target === document) moved += 1;
    };
    document.addEventListener("scroll", onScroll, true);
    const trigger = document.querySelector<HTMLElement>("[role=combobox]")!;
    trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }));
    trigger.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    await sleep(500);
    document.removeEventListener("scroll", onScroll, true);
    truthy("the list opened", document.querySelectorAll("[role=option]").length === options.length, "");
    atMost("the window did not scroll", moved, 0);
  },

  /** Many steps show in a window that scrolls: closing it, the page never grows to the height of them all. */
  async manyStepsClose() {
    const steps = Array.from({ length: 40 }, (_, i) => ({ kind: "narration" as const, key: `n${i}`, text: `Step ${i}` }));
    flushSync(() => root.render(<TurnProcess client={client} steps={steps} durationMs={52_000} />));
    await sleep(100);
    const head = document.querySelector<HTMLElement>("button[aria-expanded]")!;
    const height = () => head.parentElement!.getBoundingClientRect().height;
    head.click();
    await sleep(400);
    const open = height();
    head.click();
    let most = 0;
    for (const end = performance.now() + 400; performance.now() < end; ) {
      await new Promise(requestAnimationFrame);
      most = Math.max(most, height());
    }
    truthy("the steps were open, and closed", open > 300 && height() < 60, `${open}, then ${height()}`);
    atMost("no higher than when they were open", most - open, 0.5);
  },

  /** A turn that only thinks so far shows its head and the thought, with no piece of the steps' line between them. */
  async thinkingHasNoRows() {
    const thought = { kind: "thinking" as const, key: "t", text: "Checking what is left in the folder first.", streaming: true, startedAt: Date.now() };
    const done = { kind: "narration" as const, key: "n", text: "Looked through the folder." };
    const draw = (steps: Parameters<typeof TurnProcess>[0]["steps"]) =>
      flushSync(() => root.render(<TurnProcess client={client} steps={steps} active autoOpen startedAt={Date.now()} />));
    const rows = () => document.querySelector<HTMLElement>("button[aria-expanded]")!.nextElementSibling!.getBoundingClientRect().height;
    draw([thought]);
    await sleep(400);
    atMost("nothing between the head and the thought", rows(), 0);
    draw([done, thought]);
    await sleep(400);
    truthy("the first step shows", rows() > 20, `${rows()}`);
  },

  /** A diagram taller than a message gives it is made to fit: its last step is not cut off. */
  async tallDiagram() {
    const steps = Array.from({ length: 12 }, (_, i) => `  s${i}[Step ${i}] --> s${i + 1}[Step ${i + 1}]`);
    flushSync(() => root.render(<Markdown client={client}>{["```mermaid", "flowchart TD", ...steps, "```"].join("\n")}</Markdown>));
    const drawn = () => document.querySelector<SVGElement>("[data-streamdown=mermaid] svg[id^=mermaid]");
    for (let i = 0; i < 100 && !drawn(); i++) await sleep(100);
    await sleep(300);
    const svg = drawn();
    truthy("it is drawn", svg !== null, "");
    const box = svg?.closest("[data-streamdown=mermaid]")?.getBoundingClientRect().bottom ?? 0;
    atMost("nothing of it is below its box", (svg?.getBoundingClientRect().bottom ?? Number.POSITIVE_INFINITY) - box, 0);
  },

  /** A diagram seen before, its conversation opened again with only the diagram's foot in view: it is drawn, and what
   *  stands under it stays where it is meanwhile. */
  async diagramSeenAgain() {
    const text = ["```mermaid", "flowchart TD", "  a[Open] --> b[Read]", "  b --> c[Close]", "```", "", "After it."].join("\n");
    const block = () => document.querySelector("[data-streamdown=mermaid-block], [data-language=mermaid]");
    const drawn = async () => {
      for (let i = 0; i < 100 && !document.querySelector("[data-streamdown=mermaid] svg[id^=mermaid]"); i++) await sleep(50);
      await sleep(100);
      return document.querySelector("[data-streamdown=mermaid] svg[id^=mermaid]") !== null;
    };
    const page = (key: string) => (
      <div key={key} id="lab-page" style={{ height: 300, overflowY: "auto" }}>
        <Markdown client={client}>{text}</Markdown>
        <div style={{ height: 600 }} />
      </div>
    );
    flushSync(() => root.render(page("first")));
    let least = Number.POSITIVE_INFINITY;
    const first = setInterval(() => {
      const after = [...document.querySelectorAll("#lab-page p")].at(-1)?.getBoundingClientRect().top ?? 0;
      least = Math.min(least, after - document.querySelector("#lab-page")!.getBoundingClientRect().top);
    }, 5);
    await drawn();
    clearInterval(first);
    truthy("the first time, what stands under it never comes up into its room", least >= 250, `${least}`);
    const height = block()?.getBoundingClientRect().height ?? 0;
    flushSync(() => root.render(page("again")));
    let moved = 0;
    const watch = setInterval(() => {
      moved = Math.max(moved, Math.abs((block()?.getBoundingClientRect().height ?? 0) - height));
    }, 5);
    document.querySelector("#lab-page")!.scrollTop = height - 40;
    truthy("it is drawn with only its foot in view", await drawn(), "");
    clearInterval(watch);
    atMost("its height did not change", moved, 1);
  },

  /** Esc in the composer stops the running turn, unless it is for the input method or for something open above it. */
  async escapeInTheComposer() {
    let stops = 0;
    const onStop = () => {
      stops += 1;
    };
    const menu = (open: boolean) => (
      <div data-chat-column="">
        {open && <div data-menu="">menu</div>}
        <Composer draftKey="lab-esc" running models={{ models: [] }} onSend={async () => true} onStop={onStop} />
      </div>
    );
    flushSync(() => root.render(menu(false)));
    await sleep(500);
    const input = document.querySelector<HTMLElement>("[contenteditable=true]")!;
    input.focus();
    const esc = (init: KeyboardEventInit = {}) =>
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", keyCode: 27, bubbles: true, cancelable: true, ...init }));
    esc();
    truthy("it stops the turn", stops === 1, `${stops}`);
    esc({ isComposing: true });
    esc({ keyCode: 229 });
    truthy("not while the input method composes", stops === 1, `${stops}`);
    flushSync(() => root.render(menu(true)));
    esc();
    truthy("not with a menu open", stops === 1, `${stops}`);
  },

  /** Several questions answered from the keyboard: the number keys go on in the next one. */
  async questionsByNumberKeys() {
    const { drafts, sent } = questionCard(root, async () => ({}));
    document.querySelector<HTMLElement>("[data-choice]")!.focus();
    for (let i = 0; i < 3; i++) {
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "2", bubbles: true, cancelable: true }));
      await sleep(50);
    }
    const given = Object.keys(drafts.get(LAB_CARD).answers).join();
    truthy("each was answered", given === "q1,q2,q3" && sent.length === 1, given);
  },

  /** What was filled in is still on the card after Later, after another question, and when the answers did not go. */
  async questionsKeepWhatWasFilledIn() {
    const { drafts, sent } = questionCard(root, async () => ({ failure: "Not connected" }));
    const field = () => document.querySelector<HTMLInputElement>("[data-own]")!;
    const press = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field(), "only the centre");
    field().dispatchEvent(new Event("input", { bubbles: true }));
    await sleep(50);
    press(t("decision.later"));
    await sleep(50);
    truthy("it is folded", !field(), "");
    document.querySelector<HTMLElement>("button")!.click();
    await sleep(50);
    truthy("still written after Later", field().value === "only the centre", field().value);
    press(t("decision.next"));
    await sleep(50);
    press(t("decision.previous"));
    await sleep(50);
    truthy("still written after another question", field().value === "only the centre", field().value);
    press(t("decision.send"));
    await sleep(50);
    for (let i = 0; i < 2; i++) {
      document.querySelector<HTMLElement>("[data-choice]")!.click();
      await sleep(50);
    }
    const alert = document.querySelector("[role=alert]");
    truthy("the card says why", alert?.textContent === "Not connected", alert?.textContent ?? "");
    truthy("it is at the question it was left at", document.querySelector("[aria-pressed=true]") !== null, "");
    const again = [...document.querySelectorAll<HTMLElement>("button")].find((button) => button.textContent === t("decision.sendAgain"))!;
    again.click();
    await sleep(50);
    truthy("the same goes again", sent.length === 2 && sent[0] === sent[1], sent.join(" | "));
    truthy("nothing is lost", Object.keys(drafts.get(LAB_CARD).answers).length === 3, "");
    press(t("decision.later"));
    await sleep(50);
    const waiting = document.body.textContent ?? "";
    truthy("put off, all of them wait", waiting.includes(t("decision.waiting", { count: 3 })), waiting);
  },

  /** An answered card is away until the server says something newer of it, and there again when that is that it is open. */
  async answeredCardComesBack() {
    const asked = (submitting?: true): PendingDecision => ({ callId: LAB_CARD, questions: labQuestions.slice(0, 1), ...(submitting ? { submitting } : {}) });
    let dock!: LabDock;
    const take = (now: LabDock) => {
      dock = now;
    };
    const draw = async (key: string, pending: PendingDecision) => {
      flushSync(() => root.render(<Dock key={key} pending={pending} take={take} />));
      await sleep(50);
    };
    const first = asked();
    await draw("a", first);
    truthy("it is there", dock.cardShown, "");
    dock.onDecide("q1", { option: "a" });
    await sleep(50);
    await draw("a", first);
    truthy("answered, it is away", !dock.cardShown, "");
    await draw("a", asked(true));
    truthy("and while the server takes the answer", !dock.cardShown, "");
    await draw("a", asked());
    truthy("given back, it is there", dock.cardShown, "");
    dock.onDecide("q1", { option: "a" });
    await draw("b", asked());
    truthy("also when it was given back while another conversation was open", dock.cardShown, "");
    decisionDrafts.clear();
  },
});

const LAB_CARD = "c1";
const labQuestions = ["q1", "q2", "q3"].map((id, index) => ({
  kind: "decision" as const,
  id,
  callId: LAB_CARD,
  index,
  multiSelect: false,
  question: `Question ${id}?`,
  options: [
    { id: "a", title: "Yes" },
    { id: "b", title: "No" },
  ],
}));

type LabDock = ReturnType<typeof useDecisionDock>;
const answerTaken = async () => ({});

/** The dock of a conversation whose server takes every answer; `take` has it as it is drawn. */
function Dock({ pending, take }: { pending: PendingDecision; take: (dock: LabDock) => void }) {
  take(useDecisionDock({ pendingDecision: pending, running: false, canAttach: true, sendAnswer: answerTaken, confirmUpdate: answerTaken }));
  return null;
}

/** The card of three questions over a store of its own; `sent`: each send's answers. */
function questionCard(root: Root, outcome: () => Promise<Sent>) {
  const batch = { callId: LAB_CARD, questions: labQuestions };
  const drafts = new DecisionDrafts();
  const sent: string[] = [];
  const send: SendAnswers = (answers) => {
    sent.push(JSON.stringify(answers));
    return outcome();
  };
  const draw = () =>
    flushSync(() =>
      root.render(
        <DecisionCard
          questions={labQuestions}
          draft={drafts.get(LAB_CARD)}
          reveal={0}
          onFill={(question, filled) => drafts.fill(LAB_CARD, question, filled)}
          onShow={(index) => drafts.show(LAB_CARD, index)}
          onDecide={(question, answer) => void drafts.answer(batch, question, answer, send)}
          onSendAgain={() => void drafts.send(batch, send)}
        />,
      ),
    );
  drafts.subscribe(draw);
  draw();
  return { drafts, sent };
}
