// What the person can select in the conversation, and what a selection offers.
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";
import type { MessageQuote, ProjectedEntry } from "../../../../src/protocol.ts";
import { GookoClient } from "../client.ts";
import { ChatFileChip } from "../components/ChatFileChip.tsx";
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
  readonly drag: (from: readonly [number, number], to: readonly [number, number]) => Promise<void>;
}

export const selectionScenarios = ({ root, view, history, mount, box, sleep, truthy, drag }: Lab) => ({
  /** Text selected in a reply offers to quote it, over the selection; not words of two, of a step or of the person's own. */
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

    await select(undefined);
    const mine = [...box().querySelectorAll<HTMLElement>("[data-item-id]")].findLast((row) => row.textContent.includes("look at item"))!;
    const turn = answer.closest<HTMLElement>("[data-item-id]")!;
    const quoteButtons = [mine, turn].map((row) => row.querySelectorAll('button:is([aria-label="Quote"], [aria-label="引用"])').length);
    truthy("a button for it under the reply alone", quoteButtons.join() === "0,1", quoteButtons.join());
    // The steps, then what is under each.
    for (let round = 0; round < 2; round += 1) {
      for (const closed of turn.querySelectorAll<HTMLElement>('[aria-expanded="false"]')) closed.click();
      await sleep(500);
    }
    const stepWords = document.createTreeWalker(turn, NodeFilter.SHOW_TEXT);
    const inSteps: Text[] = [];
    while (stepWords.nextNode()) {
      const text = stepWords.currentNode as Text;
      if (!answer.contains(text) && text.data.trim().length > 8) inSteps.push(text);
    }
    let selected = 0;
    const offered: string[] = [];
    for (const text of [...mine.querySelectorAll("[data-user-text], p, div")]
      .flatMap((el) => [...el.childNodes].filter((n) => n instanceof Text))
      .concat(inSteps)) {
      const range = document.createRange();
      range.selectNodeContents(text);
      await select(range);
      if (getSelection()!.toString().trim()) selected += 1;
      if (button()) offered.push(text.data);
    }
    truthy(
      "not offered in one's own message, a thought or a step",
      selected > 4 && offered.length === 0,
      `${selected} selected, offered in ${offered.join(" | ")}`,
    );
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
    const chrome = [...box().querySelectorAll<HTMLElement>("time, button:not([data-selectable])")].map((el) => getComputedStyle(el).userSelect);
    truthy("nor the times and buttons", chrome.length > 0 && chrome.every((value) => value === "none"), chrome.join(" "));
    const dialog = document.body.appendChild(document.createElement("div"));
    dialog.dataset.modal = "";
    getSelection()!.collapse(answers.at(-1)!.firstChild, 0);
    truthy("nothing behind an open dialog", all() === "", getSelection()!.toString().slice(0, 80));
    dialog.remove();
  },

  /** What a message shows in a button (a file, a quote) is copied with the words around it. */
  async copyWordsInButtons() {
    await mount([
      {
        seq: 1,
        id: "lab-1",
        timestamp: Date.UTC(2026, 0, 5, 9),
        kind: "user",
        text: "See this.",
        quote: { text: "the quoted words", seq: 1 },
        files: [{ id: "file-1", name: "report.pdf", mediaType: "application/pdf", size: 1200 }],
      } as ProjectedEntry,
    ]);
    getSelection()!.selectAllChildren(box());
    const text = getSelection()!.toString();
    for (const words of ["See this.", "the quoted words", "report.pdf"]) truthy(`${words} is in it`, text.includes(words), text);
  },

  /** A file's link dragged out while the file is still fetched: the words the pointer passes are not selected. */
  async dragOutSelectsNothing() {
    const client = new GookoClient();
    let asked = 0;
    // Never here: the system's own drag, which would take the pointer, does not begin.
    const never = () => {
      asked += 1;
      return new Promise<boolean>(() => {});
    };
    const files = { ...client.files, drag: never };
    Object.defineProperty(client, "files", { value: files });
    flushSync(() =>
      root.render(
        <p style={{ userSelect: "text", margin: 40 }}>
          {"It is in "}
          <ChatFileChip client={client} path="/tmp/backup.json" name="backup.json" variant="inline" />
          {" too, should it be wanted back."}
        </p>,
      ),
    );
    await sleep(200);
    const link = document.querySelector("[role=link]")!.getBoundingClientRect();
    const y = link.top + link.height / 2;
    await drag([link.left + link.width / 2, y], [link.right + 120, y + 30]);
    truthy("the file was asked for", asked === 1, `${asked} times`);
    truthy("nothing is selected", getSelection()!.toString() === "", getSelection()!.toString());
  },

  /** A click beside the text drops the selection; a press on a scroll bar, to read on, keeps it. */
  async scrollBarKeepsTheSelection() {
    watchSelection();
    const page = document.body.appendChild(document.createElement("div"));
    page.style.cssText = "position: fixed; inset: 0 auto auto 0; width: 300px; height: 100px; overflow: auto";
    page.innerHTML = '<p style="user-select: text; margin: 20px">Words</p><div style="height: 500px"></div>';
    const press = (x: number) => page.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, clientX: x, clientY: 90 }));
    getSelection()!.selectAllChildren(page.querySelector("p")!);
    press(296);
    truthy("kept by the scroll bar", getSelection()!.toString() === "Words", getSelection()!.toString());
    press(100);
    truthy("dropped beside the text", getSelection()!.isCollapsed, getSelection()!.toString());
    page.remove();
  },
});
