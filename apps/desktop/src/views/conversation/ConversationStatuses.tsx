import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { IconExclamationTriangle } from "@/icons/central";
import { colors, fontSize, lineHeight, typography } from "@/theme/tokens.stylex";
import type { QueuedMessage } from "../../../../../src/protocol.ts";
import { cut } from "../../../../../src/shared/message-format.ts";
import { type ProcessStep, TurnProcess } from "../../components/TurnProcess.tsx";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { conversationStyles as styles } from "./conversation.styles.ts";
import { EntryBoundary, Gap } from "./EntryBoundary.tsx";
import { NotesLine } from "./NotesLine.tsx";

const EMPTY_PROCESS_STEPS: readonly ProcessStep[] = [];

/** Between two turns: the line that says so once it is done (`CompactionItem`), in its place from the start. */
export function CompactionStatus({ gap, overflow }: { gap: number; overflow: boolean }) {
  const t = useT();
  return (
    <>
      <Gap px={gap} />
      <div {...stylex.props(styles.msgAssistant)}>
        <TurnProcess steps={EMPTY_PROCESS_STEPS} active activeLabel={overflow ? t("chat.organizingMemoryOverflow") : t("chat.organizingMemory")} />
      </div>
    </>
  );
}

/** The person's own messages no agent got (`ConversationView.unsent`). */
export function UnsentStatus({
  messages,
  gap,
  onRestore,
  onDismiss,
}: {
  messages: readonly QueuedMessage[];
  gap: number;
  onRestore?: () => void;
  onDismiss: () => void;
}) {
  const t = useT();
  const title = t("chat.interrupted", { count: messages.length });
  return (
    <>
      <Gap px={gap} />
      <div {...stylex.props(styles.interrupted)} role="status">
        <div {...stylex.props(styles.interruptedHead)}>
          <span {...stylex.props(styles.interruptedTitle)}>
            <Icon icon={IconExclamationTriangle} />
            {title}
          </span>
          <div {...stylex.props(styles.interruptedActions)}>
            {onRestore && (
              <Button size="sm" variant="ghost" onClick={onRestore}>
                {t("chat.interruptedRestore")}
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={onDismiss}>
              {t("chat.dismiss")}
            </Button>
          </div>
        </div>
        <div {...stylex.props(styles.interruptedList)}>
          {messages.map((message) => (
            <div key={message.id} {...stylex.props(styles.interruptedItem)}>
              {message.text || message.files?.map((file) => file.name).join(", ")}
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

export function ExtensionErrorNotice({
  id,
  extensionPath,
  event,
  body,
  fallback,
  gap,
  highlighted,
}: {
  id: string;
  extensionPath?: string;
  event?: string;
  body: string;
  fallback: ReactNode;
  gap?: number;
  highlighted?: boolean;
}) {
  const t = useT();
  const firstLine = body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  const clipped = firstLine && cut(firstLine, 52);
  const label = clipped ? t("chat.findingLine", { title: t("chat.extensionFailed"), text: clipped }) : t("chat.extensionFailed");
  const source = [extensionPath, event].filter(Boolean);
  const hasDetails = source.length > 0 || Boolean(body.trim());
  return (
    <EntryBoundary fallback={fallback} gap={gap}>
      <NotesLine label={label} dot="wait" itemId={id} highlighted={highlighted}>
        {hasDetails ? (
          <div {...stylex.props(extStyles.detail)}>
            {source.map((line) => (
              <div key={line} {...stylex.props(extStyles.source)}>
                {line}
              </div>
            ))}
            {body.trim() && <pre {...stylex.props(extStyles.body)}>{body.trim()}</pre>}
          </div>
        ) : null}
      </NotesLine>
    </EntryBoundary>
  );
}

const extStyles = stylex.create({
  detail: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    minWidth: 0,
  },
  source: {
    fontFamily: typography.mono,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.muted,
    overflowWrap: "anywhere",
  },
  body: {
    margin: 0,
    fontFamily: typography.mono,
    fontSize: fontSize.code,
    lineHeight: lineHeight.code,
    color: colors.text,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
});
