// The Markdown of a message bubble. The bubble has a color of its own, so its text keeps to one: links and mentions
// are told by their weight, nothing has a mark or an avatar, and code is plain. iOS: ChatRowLayout+Bubble.swift.
// Formulas, diagrams and HTML stay as they were typed.
import * as stylex from "@stylexjs/stylex";
import { isValidElement, memo, type ReactNode, useMemo } from "react";
import { type PluginConfig, Streamdown, type StreamdownProps } from "streamdown";
import { mergeStylexClass } from "@/theme/shared.styles";
import { parseGookoUri } from "../../../../src/shared/gooko-uri.ts";
import { prepareBubbleText, webPicture } from "../bubbleText.ts";
import type { GookoClient } from "../client.ts";
import { cjkPlugin } from "../markdownCjk.ts";
import { MENTION_TAG, type MentionTarget } from "../mentions.ts";
import { EmailLink, LinkHoverPreview, mailtoAddress } from "./LinkHoverPreview.tsx";
import { MarkdownCheckbox } from "./Markdown.tsx";
import { MarkdownTable } from "./MarkdownTable.tsx";
import { MentionChip, useMentions } from "./MentionChip.tsx";
import { bubbleRemarkPlugins, LINKS, REHYPE_PLUGINS } from "./markdownPlugins.ts";
import { TaskLink } from "./TaskLink.tsx";

const NO_TARGETS: readonly MentionTarget[] = [];
const PLUGINS: PluginConfig = { cjk: cjkPlugin };

function BubbleLink({ client, href = "", children }: { client: GookoClient; href?: string; children?: ReactNode }) {
  const gooko = parseGookoUri(href);
  if (gooko?.kind === "task") return <TaskLink client={client} id={gooko.id} checked={false} preview bare words={children} />;
  if (gooko) return children;
  const email = mailtoAddress(href);
  if (email) {
    return (
      <EmailLink href={href} address={email}>
        {children}
      </EmailLink>
    );
  }
  return <LinkHoverPreview href={href}>{children}</LinkHoverPreview>;
}

/** A picture on the web is never loaded, as in a reply: it is a link. One on this computer was made text before (`remarkTyped`). */
function BubblePicture({ src, alt }: { src?: string; alt?: string }) {
  if (!src) return alt;
  const { href, words } = webPicture(src, alt);
  return <LinkHoverPreview href={href}>{words}</LinkHoverPreview>;
}

function BubbleCode({ children }: { children?: ReactNode }) {
  const code = isValidElement<{ children?: ReactNode }>(children) ? children.props.children : children;
  return (
    <pre>
      <code>{typeof code === "string" ? code.replace(/\n$/, "") : code}</code>
    </pre>
  );
}

function BubbleMention({ target, children: written }: { target?: string; children?: ReactNode }) {
  const { targets, onOpen } = useMentions();
  const found = targets.find((item) => item.id === target);
  return found ? <MentionChip target={found} onOpen={onOpen} bare /> : written;
}

export const BubbleMarkdown = memo(function BubbleMarkdown({ client, children }: { client: GookoClient; children: string }) {
  const mentions = useMentions();
  // The list is new with any change to an assistant: a text without a name is not read again for it.
  const targets = children.includes("@") ? mentions.targets : NO_TARGETS;
  const remarkPlugins = useMemo(() => bubbleRemarkPlugins(targets), [targets]);
  const components = useMemo<StreamdownProps["components"]>(
    () => ({
      a: ({ href, children: words }: { href?: string; children?: ReactNode }) => (
        <BubbleLink client={client} href={href}>
          {words}
        </BubbleLink>
      ),
      img: BubblePicture,
      pre: BubbleCode,
      input: MarkdownCheckbox,
      table: MarkdownTable,
      [MENTION_TAG]: BubbleMention,
    }),
    [client],
  );
  return (
    <div {...mergeStylexClass("gooko-prose", stylex.props(styles.text))} data-bubble="">
      <Streamdown
        mode="static"
        controls={false}
        linkSafety={LINKS}
        plugins={PLUGINS}
        components={components}
        remarkPlugins={remarkPlugins}
        rehypePlugins={REHYPE_PLUGINS}
      >
        {prepareBubbleText(children)}
      </Streamdown>
    </div>
  );
});

const styles = stylex.create({
  text: { userSelect: "text", minWidth: 0, maxWidth: "100%", overflowWrap: "anywhere" },
});
