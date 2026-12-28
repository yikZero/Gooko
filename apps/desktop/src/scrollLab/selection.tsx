// What the person can select in the conversation, and what a selection offers.
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";
import type { MessageQuote, ProjectedEntry } from "../../../../src/protocol.ts";
import { watchSelection } from "../selection.ts";
import { QuoteActionsContext } from "../views/conversation/quoting.ts";

interface Lab {
  readonly root: Root;
  /** The conversation with `history` in it. */
  readonly view: () => ReactNode;
  readonly history: ProjectedEntry[];
  readonly mount: (entries: ProjectedEntry[]) => Promise<void>;
  readonly box: () => HTMLElement;
  readonly sleep: (ms: number) => Promise<unknown>;
  readonly truthy: (name: string, ok: boolean, detail?: string) => void;
}

export const selectionScenarios = ({ root, view, history, mount, box, sleep, truthy }: Lab) => ({
  /** Text selected in a message offers to quote it, over the selection; words of two messages, or of none, do not. */
  async quoteSelection() {
    const quotes: MessageQuote[] = [];
    flushSync(() => root.render(<QuoteActionsContext value={{ quote: (quote) => quotes.push(quote) }}>{view()}</QuoteActionsContext>));
    await sleep(1200);
    const button = () => document.querySelector<HTMLElement>("[data-quote-toolbar]:not([data-ending-style]) button");
    const answers = [...box().querySelectorAll<HTMLElement>("[data-final-answer]")];
    const answer = answers.at(-1)!;
    const paragraph = answer.querySelector("p")!;
    paragraph.scrollIntoView({ block: "center" });
    // As a triple click leaves it: the end is at the start of the block after.
    const after = document.createRange();
    after.selectNodeContents(paragraph);
    after.setEnd(paragraph.nextElementSibling!, 0);
    const select = async (range: Range | undefined) => {
      getSelection()!.removeAllRanges();
      if (range) getSelection()!.addRange(range);
      await sleep(400);
    };
    await select(after);
    const shown = button()?.getBoundingClientRect();
    const words = paragraph.getBoundingClientRect();
    truthy("offered over the selection", Boolean(shown && shown.bottom <= words.top && shown.bottom > words.top - 40), JSON.stringify([shown, words]));
    button()?.click();
    await sleep(400);
    const entry = history.findLast((e) => e.kind === "assistant");
    truthy(
      "the quote is those words, and leads back to the answer",
      quotes[0]?.text === paragraph.textContent && quotes[0]?.seq === entry?.seq,
      JSON.stringify(quotes),
    );
    truthy("the selection and its button are gone", getSelection()!.isCollapsed && !button(), "");
    const across = document.createRange();
    across.setStart(answers.at(-2)!, 0);
    across.setEnd(answer, 1);
    await select(across);
    truthy("not offered across two messages", !button(), "");
  },

  /** ⌘A takes the conversation last clicked in, without the times and buttons in it, and never the window around it. */
  async selectAllInConversation() {
    watchSelection();
    const label = document.body.insertBefore(document.createElement("h1"), document.body.firstChild);
    label.textContent = "A heading of the window";
    await mount(history);
    const all = () => {
      document.execCommand("selectAll");
      return getSelection()!.toString();
    };
    getSelection()!.removeAllRanges();
    truthy("nothing clicked: nothing selected", all() === "", getSelection()!.toString().slice(0, 80));
    const answers = [...box().querySelectorAll<HTMLElement>("[data-final-answer] p")];
    getSelection()!.collapse(answers.at(-1)!.firstChild, 0);
    const text = all();
    const lost = answers.filter((p) => !text.includes(p.textContent.trim()));
    truthy(
      "every answer is in it",
      answers.length > 1 && lost.length === 0,
      `${lost.length} of ${answers.length} missing: ${lost[0]?.textContent.slice(0, 80)}`,
    );
    truthy("the window's own words are not", !text.includes(label.textContent), "");
    const chrome = [...box().querySelectorAll<HTMLElement>("time, button")].map((el) => getComputedStyle(el).userSelect);
    truthy("nor the times and buttons", chrome.length > 0 && chrome.every((value) => value === "none"), chrome.join(" "));
  },
});
