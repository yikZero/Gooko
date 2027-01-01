// An answer that gives way to what its person wrote meanwhile (I4 in docs/guardrails/waiting-messages.md). What it has
// said stays, up to the end of a sentence, with the thought before it; a thought or tool call still being made is dropped.
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { openFence } from "../shared/markdown-fences.ts";

/** The mark on an answer that gave way. */
const GAVE_WAY = "gave_way";

/** The longest an answer goes on to end its sentence. */
const LAST_WORDS_MS = 1_500;

/** The end of a sentence, with what closes behind it. A dot counts once a space follows, and not after a number that begins
 * the line or a single letter: `0.5`, `a.ts`, `**2.` and `e.g.` go on. */
const SENTENCE_END = /(?:(?<!^[\s>#*_-]*\d{1,3}|(?<!\p{L})\p{L})[.!?]["'”’)\]*_`]*(?=\s)|[。！？…]["'”’」』）)\]*_`]*|\n)/gmu;
const ENDED = /[.!?。！？…:：]["'”’」』）)\]*_`]*$/;

export class GivingWay {
  readonly #request = new AbortController();
  /** The text being written when their message came: which part of the answer, and how long it was. */
  #text: { readonly part: number; readonly length: number } | undefined;
  #lastWords: NodeJS.Timeout | undefined;
  /** The answer as far as it has got. */
  #answer: AssistantMessage | undefined;

  /** Ends the request to the provider. */
  get signal(): AbortSignal {
    return this.#request.signal;
  }

  /** Their message came. */
  begin(): void {
    if (this.#text) return;
    const parts = this.#answer?.content ?? [];
    const last = parts.at(-1);
    this.#text = { part: parts.length - 1, length: last?.type === "text" ? last.text.trimEnd().length : 0 };
    if (!this.#ends()) this.#lastWords = setTimeout(() => this.#request.abort(), LAST_WORDS_MS);
  }

  /** They took it back before the answer ended for it: the answer goes on. */
  cancel(): void {
    if (this.signal.aborted) return;
    this.close();
    this.#text = undefined;
  }

  /** The answer has got as far as this; whether it ends here. */
  endsWith(answer: AssistantMessage): boolean {
    this.#answer = answer;
    return this.#ends();
  }

  /** Ends it if it is not writing to them, or its sentence is complete. */
  #ends(): boolean {
    if (!this.#text) return false;
    const parts = this.#answer?.content ?? [];
    const last = parts.at(-1);
    const writes = last?.type === "text" && last.text.trim() !== "" && parts.length === this.#text.part + 1;
    if (!writes || endOfSentence(last.text, this.#text.length) !== undefined) this.#request.abort();
    return this.signal.aborted;
  }

  /** What stays of it, or of `nothing` when it had not begun. */
  kept(nothing: AssistantMessage): AssistantMessage {
    this.close();
    const { errorMessage: _error, ...answer } = this.#answer ?? nothing;
    const { part: writing, length } = this.#text!;
    const content = answer.content.slice(0, writing + 1).flatMap((part, index): AssistantMessage["content"] => {
      if (part.type === "thinking") return index < writing ? [part] : [];
      if (part.type !== "text" || !part.text.trim()) return [];
      // Without its signature, which belongs to a thought that is not sent back.
      return [{ type: "text", text: index === answer.content.length - 1 ? ended(part.text, length) : part.text }];
    });
    const said = content.some((part) => part.type === "text") ? content : [];
    return { ...answer, content: said, stopReason: "stop", diagnostics: [...(answer.diagnostics ?? []), { type: GAVE_WAY, timestamp: Date.now() }] };
  }

  close(): void {
    clearTimeout(this.#lastWords);
  }
}

/** Whether an assistant's message, as it is stored, is an answer that gave way: its turn went on. */
export const gaveWay = ({ diagnostics }: { readonly diagnostics?: unknown }): boolean =>
  Array.isArray(diagnostics) && diagnostics.some((diagnostic) => diagnostic?.type === GAVE_WAY);

/** The same message as it is sent back: some providers take a thought back only with the whole answer it led to. */
export function withoutThoughts(message: Message): Message {
  if (message.role !== "assistant" || !gaveWay(message)) return message;
  return { ...message, content: message.content.filter((part) => part.type !== "thinking") };
}

const isInCode = (text: string) => openFence(undefined, text) !== undefined;

/** Where the sentence that `text` was in at `from` ends; in code and tables, the line. */
function endOfSentence(text: string, from: number): number | undefined {
  const line = text.slice(text.lastIndexOf("\n", from - 1) + 1);
  const byLine = isInCode(text.slice(0, from)) || line.trimStart().startsWith("|");
  for (const { index, 0: end } of text.matchAll(SENTENCE_END)) if (index + end.length >= from && (!byLine || end === "\n")) return index + end.length;
  return undefined;
}

function ended(text: string, from: number): string {
  const end = endOfSentence(text, from);
  if (end !== undefined) return text.slice(0, end).trimEnd();
  const said = text.trimEnd();
  return ENDED.test(said) || isInCode(said) ? said : `${said}…`;
}
