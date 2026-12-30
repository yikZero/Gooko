// The text of a message bubble: as it was typed, with code, links and mentions told apart (typedText.ts). The bubble has
// a color of its own, so nothing in it has another: links and mentions are medium, without a mark or an avatar, and code
// stands on a shade of the same ink. iOS: ChatMarkdown.bubble.
import * as stylex from "@stylexjs/stylex";
import { Fragment, memo } from "react";
import { fontSize, lineHeight, typography } from "@/theme/tokens.stylex";
import { findMentions, splitMentions } from "../mentions.ts";
import { type TypedPart, typedParts } from "../typedText.ts";
import { ExternalLink } from "./ExternalLink.tsx";
import { MentionChip, useMentions } from "./MentionChip.tsx";
import { mediaStyles } from "./media.styles.ts";

export const BubbleText = memo(function BubbleText({ text }: { text: string }) {
  return typedParts(text).map((part, i) => <Part key={i} part={part} />);
});

function Part({ part }: { part: TypedPart }) {
  switch (part.kind) {
    case "text":
      return <WithMentions text={part.text} />;
    case "code":
      return <code {...stylex.props(styles.code)}>{part.text}</code>;
    case "block":
      return <pre {...stylex.props(styles.block)}>{part.text}</pre>;
    case "link":
      return (
        <ExternalLink href={part.href} {...stylex.props(mediaStyles.bubbleLink)}>
          {part.text}
        </ExternalLink>
      );
  }
}

function WithMentions({ text }: { text: string }) {
  const { targets, onOpen } = useMentions();
  return splitMentions(text, findMentions(text, targets)).map((part, i) =>
    typeof part === "string" ? (
      <Fragment key={i}>{part}</Fragment>
    ) : (
      <MentionChip key={i} target={part.target} onOpen={onOpen} typed={text.slice(part.start, part.end)} />
    ),
  );
}

const styles = stylex.create({
  code: {
    paddingBlock: 2,
    paddingInline: 4,
    borderRadius: 5,
    backgroundColor: "var(--gooko-typed-code)",
    // Broken over two lines, each piece has its own rounded ends.
    boxDecorationBreak: "clone",
    WebkitBoxDecorationBreak: "clone",
    fontFamily: typography.mono,
    fontSize: "0.87em",
    // It adds no height to its line.
    lineHeight: 1,
  },
  // Wrapped, not scrolled: a bubble is narrow, and what was pasted into it is to be read.
  block: {
    marginBlockStart: { default: 8, ":first-child": 4 },
    marginBlockEnd: { default: 8, ":last-child": 4 },
    paddingBlock: 8,
    paddingInline: 12,
    borderRadius: 10,
    backgroundColor: "color-mix(in srgb, currentColor 10%, transparent)",
    fontFamily: typography.mono,
    fontSize: fontSize.code,
    lineHeight: lineHeight.code,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
});
