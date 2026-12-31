// `@Name` of a known assistant inside message text: its avatar and name (in a bubble only the name), opening its conversation.
import * as stylex from "@stylexjs/stylex";
import { createContext, type KeyboardEvent, useContext } from "react";
import { initialsOf } from "@/components/ui/Avatar";
import { avatarTint } from "@/theme/avatarTint";
import { colors, radii } from "@/theme/tokens.stylex";
import { useT } from "../i18n.ts";
import type { MentionTarget } from "../mentions.ts";
import { isGookoId } from "../navigation.ts";
import { useGookoIdentity } from "./GookoIdentity.tsx";
import { InlineMark } from "./LinkBrandIcon.tsx";
import { mediaStyles } from "./media.styles.ts";
import { assistantAvatarSrc } from "./StatusMark.tsx";

export interface MentionContextValue {
  readonly targets: readonly MentionTarget[];
  /** `title` stands in the header until the conversation is there. */
  readonly onOpen?: (conversationId: string, title?: string) => void;
}

const NO_MENTIONS: MentionContextValue = { targets: [] };

/** The assistants a message may mention, and how to open one; without a provider nothing is a mention. */
export const MentionContext = createContext<MentionContextValue>(NO_MENTIONS);

export function useMentions(): MentionContextValue {
  return useContext(MentionContext);
}

/** `typed`: the mention as it was written, in the text's own look, for a message bubble (BubbleText.tsx). */
export function MentionChip({ target, onOpen, typed }: { target: MentionTarget; onOpen?: (conversationId: string) => void; typed?: string }) {
  const t = useT();
  const own = useGookoIdentity();
  const src = isGookoId(target.conversationId) ? own.src : assistantAvatarSrc(target);
  const monogram = stylex.props(styles.avatar, styles.monogram);
  const open = onOpen && target.conversationId ? () => onOpen(target.conversationId) : undefined;
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    open?.();
  };
  return (
    // A span, not a button: the name stays selectable, and a copy of the message gives `@Name` back.
    <span
      {...stylex.props(styles.chip, open && (typed ? mediaStyles.bubbleLink : styles.chipLink))}
      data-mention={target.id}
      {...(open ? { role: "link", tabIndex: 0, title: t("chat.openAssistant", { name: target.name }), onClick: open, onKeyDown } : {})}
    >
      {!typed && (
        <InlineMark>
          {src ? (
            <img src={src} alt="" {...stylex.props(styles.avatar, styles.picture)} />
          ) : (
            // The avatar's tint for this name; the initial is generated content, so it is never selected or copied.
            <span data-initial={initialsOf(target.name)} aria-hidden="true" {...monogram} style={{ ...monogram.style, ...avatarTint(target.id) }} />
          )}
        </InlineMark>
      )}
      {/* Not shown beside the avatar, which stands for it, but part of the selection and of what is copied. */}
      {!typed && <span {...stylex.props(styles.at)}>@</span>}
      {typed ?? target.name}
    </span>
  );
}

const styles = stylex.create({
  chip: {
    whiteSpace: "nowrap",
    borderRadius: radii.xs,
  },
  chipLink: {
    backgroundColor: {
      default: "transparent",
      ":hover": colors.hover,
    },
    boxShadow: {
      default: "none",
      ":hover": `0 0 0 2px ${colors.hover}`,
    },
    outlineOffset: 1,
  },
  // In the middle of its box (`InlineMark`), a little smaller: a square looks larger than the circle of a site's mark.
  avatar: {
    position: "absolute",
    top: "calc(0.5em / 14)",
    left: "calc(0.5em / 14)",
    boxSizing: "border-box",
    width: "calc(12em / 14)",
    height: "calc(12em / 14)",
    borderRadius: "calc(3em / 14)",
    userSelect: "none",
  },
  picture: {
    objectFit: "cover",
  },
  monogram: {
    overflow: "hidden",
    lineHeight: "calc(12em / 14)",
    textAlign: "center",
    "::before": {
      content: "attr(data-initial)",
      display: "block",
      fontSize: "calc(7.5em / 14)",
      fontWeight: 500,
      lineHeight: "calc(12em / 7.5)",
    },
  },
  // Takes no room, yet stays in the text flow: out-of-flow text would copy on a line of its own.
  at: {
    fontSize: 0,
  },
});
