// A message bubble's text as Markdown without losing what was typed. A reply leaves out what it cannot show; a person's
// `<Button>` or picture of a file they have would then be gone from their own message. iOS has the same rules
// (ChatMarkdownTyped.swift); both run test/fixtures/markdown-typed.json. Pure, the mdast tree is walked by hand.
import { closeAutolinkEmphasis, separateNumberedLists } from "./markdownBreaks.ts";
import { cjkEmphasisSpacing } from "./markdownCjk.ts";

interface MdNode {
  type: string;
  value?: string;
  url?: string;
  alt?: string | null;
  children?: MdNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
}

const OPENS = /^(?:mailto:|gooko:\/\/tasks\/)/i;

export const isWebAddress = (url: string): boolean => /^(?:https?:)?\/\//i.test(url);

/** A picture on the web is never loaded: it is a link, by its description or its site. */
export function webPicture(src: string, alt?: string): { href: string; words: string } {
  const href = src.startsWith("//") ? `https:${src}` : src;
  return { href, words: alt || (URL.parse(href)?.host ?? href) };
}

/** The text rewrites run before a bubble's text is parsed. */
export function prepareBubbleText(text: string): string {
  return cjkEmphasisSpacing(closeAutolinkEmphasis(separateNumberedLists(text)));
}

// A tag, and the lines that define a link or a footnote and show nothing themselves.
const LOSING = ["htmlFlow", "htmlText", "definition", "gfmFootnoteDefinition"];

/** Remark plugin: a tag is text like any other, and what stands beside it is still Markdown. */
export function remarkKeepTyped(this: { data(): object }) {
  const data = this.data() as { micromarkExtensions?: unknown[] };
  data.micromarkExtensions = [...(data.micromarkExtensions ?? []), { disable: { null: LOSING } }];
}

/** Remark plugin: a link that opens nothing is its words, a picture not on the web its description, and no message is
 * empty. */
export function remarkTyped() {
  const typed = (node: MdNode, source: string): MdNode[] => {
    if (node.type === "strong") {
      // `__init__` without backticks is a name; bold is written with `**`.
      const name = source.slice(node.position?.start.offset, node.position?.end.offset);
      if (/^__[A-Za-z]\w*__$/.test(name)) return [{ type: "text", value: name }];
    }
    if (node.type === "image" && !isWebAddress(node.url ?? "")) return [{ type: "text", value: node.alt || node.url || "" }];
    if (!node.children) return [node];
    node.children = node.children.flatMap((child) => typed(child, source));
    return node.type === "link" && !isWebAddress(node.url ?? "") && !OPENS.test(node.url ?? "") ? node.children : [node];
  };
  return (tree: MdNode, file: { value: unknown }) => {
    typed(tree, String(file.value));
    // Marks around nothing (`1.`, `#`, `---` alone) are what the person meant to say.
    if (!shows(tree)) tree.children = [{ type: "paragraph", children: [{ type: "text", value: String(file.value) }] }];
  };
}

function shows(node: MdNode): boolean {
  if (node.type === "image" || node.type === "code") return true;
  return !!node.value?.trim() || !!node.children?.some(shows);
}
