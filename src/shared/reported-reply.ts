// The last reply of a task or an assistant, as the assistant that handed the work out is given it. Pure: the server
// cuts it, and the agents' extensions tell whoever writes one how much arrives.
import { openFence } from "./markdown-fences.ts";
import { safeSlice } from "./message-format.ts";

/** A reply up to this long is handed back whole; of a longer one, its beginning and its end. */
export const REPORTED_CHARS = 6000;

/** Where text may be cut, the best first: between paragraphs, between lines, between sentences. */
const BREAKS = [/\n[ \t]*\n/g, /\n/g, /[。！？；]|[.!?;](?=\s)/g];
/** A Markdown link or picture, or a bare address: half of one leads nowhere. */
const LINK = /!?\[[^\]\n]*\]\([^)\n]*\)|\b[a-z]{2,10}:\/\/[^\s)>\]"'，。；、）]+/gi;
/** How far around a cut a link that it would go through is looked for. */
const LINK_REACH = 2000;

/** Where to cut between `from` and `to`, to keep what comes before (`start`) or after it (`end`): as much as a good break leaves. */
function cutAt(text: string, from: number, to: number, keep: "start" | "end"): number {
  const near = Math.max(0, from - LINK_REACH);
  const links = [...text.slice(near, to + LINK_REACH).matchAll(LINK)].map((link) => ({ from: near + link.index, to: near + link.index + link[0].length }));
  const linkAt = (at: number) => links.find((link) => link.from < at && at < link.to);
  for (const mark of BREAKS) {
    const places = [...text.slice(from, to).matchAll(mark)].map((found) => from + found.index + found[0].length).filter((at) => !linkAt(at));
    const place = keep === "start" ? places.at(-1) : places[0];
    if (place !== undefined) return place;
  }
  const edge = keep === "start" ? to : from;
  const link = linkAt(edge);
  const beside = keep === "start" ? link?.from : link?.to;
  return beside !== undefined && beside > 0 && beside < text.length ? beside : edge;
}

/**
 * `text` as it is handed back: whole up to `max` characters, else its beginning (the result) and its end (what is not
 * done, not checked or to be decided often comes last), with how much is left out between them and the tool that has it
 * all (`whole`). A code block cut through is closed and opened again, so what follows does not read as code.
 */
export function reportedReply(text: string, whole: "get_task" | "get_assistant", max = REPORTED_CHARS): string {
  if (text.length <= max) return text;
  const half = Math.floor(max / 2);
  const slack = Math.floor(half / 4);
  const start = safeSlice(text, 0, cutAt(text, half - slack, half, "start")).trimEnd();
  const from = cutAt(text, text.length - half, text.length - half + slack, "end");
  const end = safeSlice(text, from).replace(/^\n+/, "");
  const startFence = openFence(undefined, start);
  const endFence = openFence(undefined, text.slice(0, from));
  return [
    startFence ? `${start}\n${startFence}` : start,
    `[Gooko left out ${text.length - start.length - end.length} characters here; ${whole} has the whole reply]`,
    endFence ? `${endFence}\n${end}` : end,
  ].join("\n\n");
}
