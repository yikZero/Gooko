// The text of a message bubble on the desktop (apps/desktop/src/bubbleText.ts), as it is on the page. iOS runs the same
// cases (apps/ios/GookoTests/ChatBubbleTests.swift).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { prepareBubbleText } from "../apps/desktop/src/bubbleText.ts";
import { bubbleRemarkPlugins, REHYPE_PLUGINS } from "../apps/desktop/src/components/markdownPlugins.ts";
import { MENTION_TAG, mentionTargets } from "../apps/desktop/src/mentions.ts";

const desktop = createRequire(new URL("../apps/desktop/package.json", import.meta.url));
const React = desktop("react") as { createElement: (type: unknown, props: object | null, ...children: unknown[]) => unknown };
const { renderToStaticMarkup } = desktop("react-dom/server") as { renderToStaticMarkup: (element: unknown) => string };
const { Streamdown } = (await import(new URL("../apps/desktop/node_modules/streamdown/dist/index.js", import.meta.url).href)) as {
  Streamdown: unknown;
};

const CASES: readonly { why: string; text: string; shown: string }[] = JSON.parse(
  readFileSync(new URL("fixtures/markdown-typed.json", import.meta.url), "utf8"),
);
const TARGETS = mentionTargets([{ id: "biscuit", name: "Biscuit", conversationId: "assistant_biscuit" }], "main_u-test");

/** What a reader sees, the links and mentions among it in the order they stand. */
function read(text: string): { shown: string; links: string[]; mentions: string[] } {
  const links: string[] = [];
  const mentions: string[] = [];
  type Props = { href?: string; src?: string; alt?: string; target?: string; children?: unknown };
  const link = ({ href, src, alt, children }: Props) => {
    links.push(href ?? src ?? "");
    return React.createElement("a", null, children ?? alt);
  };
  const html = renderToStaticMarkup(
    React.createElement(
      Streamdown,
      {
        mode: "static",
        controls: false,
        remarkPlugins: bubbleRemarkPlugins(TARGETS),
        rehypePlugins: REHYPE_PLUGINS,
        components: {
          a: link,
          img: link,
          pre: ({ children }: Props) => React.createElement("pre", null, children),
          code: ({ children }: Props) => React.createElement("code", null, children),
          [MENTION_TAG]: ({ target, children }: Props) => {
            mentions.push(target ?? "");
            return React.createElement("b", null, children);
          },
        },
      },
      prepareBubbleText(text),
    ),
  );
  const shown = html
    .replace(/<(?:br|\/p|\/pre|\/li|\/h\d)[^>]*>/g, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&");
  return { shown: shown.replace(/\s+/g, " ").trim(), links, mentions };
}

test("nothing a person typed is missing from their bubble, over the cases both apps run", () => {
  for (const { why, text, shown } of CASES) assert.equal(read(text).shown, shown, why);
});

test("only what opens is a link, a picture on the web included", () => {
  const { links } = read(
    "[a](https://example.com/a) [b](./b.md) [c](/etc/hosts) [d](gooko://tasks/t1) ![e](https://example.com/e.png) ![f](f.png) https://example.com/g",
  );
  assert.deepEqual(links, ["https://example.com/a", "gooko://tasks/t1", "https://example.com/e.png", "https://example.com/g"]);
});

test("a name in code or in a link is not a mention", () => {
  const { mentions } = read(
    [
      "@Gooko 看 `@Biscuit` 和 ``a ` @Biscuit``",
      "[@Biscuit](https://example.com/@gooko) https://example.com/@Biscuit <https://x.dev/@Biscuit>",
      "```sh",
      "echo @Gooko",
      "```",
      "~~~",
      "@Biscuit",
      "~~~",
      "完了 @Biscuit",
      "```",
      "@Gooko",
    ].join("\n"),
  );
  assert.deepEqual(mentions, ["main", "biscuit"]);
});
