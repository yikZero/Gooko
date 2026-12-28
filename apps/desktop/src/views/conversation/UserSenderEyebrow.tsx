// Right-aligned eyebrow above user-side messages that came through another assistant (e.g. Gooko, Starlight): one it
// wrote, or the person's own words it sent along, which are not the assistant's and so go without its picture.

import * as stylex from "@stylexjs/stylex";
import { Tooltip } from "@/components/ui/Tooltip";
import { colors, fontSize, lineHeight, motion, radii } from "@/theme/tokens.stylex";
import type { QueuedSender } from "../../client.ts";
import { SenderAvatar } from "../../components/SenderAvatar.tsx";
import { useT } from "../../i18n.ts";

const styles = stylex.create({
  // Who it came through, over the words: ⌘A leaves it out, as it does the time under them.
  eyebrow: {
    userSelect: "none",
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    fontWeight: 500,
    color: colors.muted,
    paddingBlock: 2,
    paddingInline: 4,
    borderRadius: radii.xs,
  },
  eyebrowBtn: {
    borderWidth: 0,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.hover,
    },
    color: {
      default: colors.muted,
      ":hover": colors.ink,
    },
    transitionProperty: "background-color, color",
    transitionDuration: motion.fast,
    transitionTimingFunction: "ease",
  },
});

export function UserSenderEyebrow({
  sender,
  forwarded,
  onSelectConversation,
}: {
  sender: QueuedSender;
  /** The message under it is the person's, from their conversation with `sender`. */
  forwarded?: boolean;
  onSelectConversation?: (conversationId: string) => void;
}) {
  const t = useT();
  const avatar = !forwarded && <SenderAvatar sender={sender} size={16} />;
  const label = <span>{t(forwarded ? "chat.forwardedFrom" : "chat.fromAssistant", { name: sender.name })}</span>;

  if (onSelectConversation && sender.conversationId) {
    return (
      <Tooltip content={t("chat.openAssistant", { name: sender.name })} side="top">
        <button type="button" {...stylex.props(styles.eyebrow, styles.eyebrowBtn)} onClick={() => onSelectConversation(sender.conversationId)}>
          {avatar}
          {label}
        </button>
      </Tooltip>
    );
  }
  return (
    <div {...stylex.props(styles.eyebrow)}>
      {avatar}
      {label}
    </div>
  );
}
