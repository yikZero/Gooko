// The desktop's own React, drawing into the least of a document it accepts: for what depends on when effects run, which
// needs no page. What is drawn is text or nothing.
import { createRequire } from "node:module";
import { setImmediate as turn } from "node:timers/promises";

interface Root {
  render(node: unknown): void;
  unmount(): void;
}

interface TextNode {
  readonly nodeType: 3;
  nodeValue: string;
}

const require = createRequire(new URL("../apps/desktop/package.json", import.meta.url));
export const createElement: (type: unknown, props?: object) => object = require("react").createElement;
const createRoot: (container: unknown) => Root = require("react-dom/client").createRoot;

/** What React looks up on the page as it draws. */
const page = { nodeType: 9, addEventListener() {}, createTextNode: (nodeValue: string): TextNode => ({ nodeType: 3, nodeValue }) };
Object.assign(globalThis, { window: globalThis, document: page, HTMLIFrameElement: class {} });

/** Lets React draw, and run its effects, as far as it can go. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await turn();
}

/** A place to draw in. `onDrawn` is called as text comes into it: before the effects of what drew it. */
export function reactRoot(onDrawn: () => void = () => {}) {
  const nodes: TextNode[] = [];
  const root = createRoot({
    nodeType: 1,
    nodeName: "DIV",
    tagName: "DIV",
    namespaceURI: "http://www.w3.org/1999/xhtml",
    ownerDocument: page,
    addEventListener() {},
    appendChild: (node: TextNode) => {
      nodes.push(node);
      onDrawn();
    },
    insertBefore: (node: TextNode, before: TextNode) => nodes.splice(nodes.indexOf(before), 0, node),
    removeChild: (node: TextNode) => nodes.splice(nodes.indexOf(node), 1),
  });
  return {
    draw: (node: object) => root.render(node),
    text: () => nodes.map((node) => node.nodeValue).join(""),
    unmount: () => root.unmount(),
  };
}
