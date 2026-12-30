// User-side message row (person's own message, structured decision answers, or delegated prompt from another assistant,
// with the person's words that led to it folded into the line above it) plus the shared message timestamp tooltip.
// System wake-ups never use this component.

import * as stylex from "@stylexjs/stylex";
import { memo, useEffect, useState } from "react";
import { Fold } from "@/components/ui/Fold";
import { HoverCard } from "@/components/ui/HoverCard";
import { IconButton } from "@/components/ui/IconButton";
import { TextButton } from "@/components/ui/TextButton";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconPencil, IconTrashCan } from "@/icons/central";
import { messageHoverMarker } from "@/theme/markers.stylex";
import type { ProjectedEntry, QueuedSender } from "../../../../../src/protocol.ts";
import type { GookoClient, QueuedMessage } from "../../client.ts";
import { useClock } from "../../clock.ts";
import { BubbleText } from "../../components/BubbleText.tsx";
import { type AskQuestion, isSkippedAnswer } from "../../decisions.ts";
import { useRegionLocale, useT } from "../../i18n.ts";
import { formatMessageTime, formatMessageTimeFull } from "../../time.ts";
import { CollapsibleUserBubble } from "./CollapsibleUserBubble.tsx";
import { conversationStyles as styles } from "./conversation.styles.ts";
import { usePersistedOpen } from "./expandState.tsx";
import { MessageCopy } from "./MessageCopy.tsx";
import { AskPreviewContent } from "./PreviewCards.tsx";
import { QuotedPassage } from "./QuotedPassage.tsx";
import { isOwnWords } from "./sendingEcho.ts";
import { UserAttachments } from "./UserAttachments.tsx";
import { UserSenderEyebrow } from "./UserSenderEyebrow.tsx";

export type UserEntryLike = Extract<ProjectedEntry, { readonly kind: "user" }>;

export function MessageTimestamp({ at, hoverOnly }: { at: number; hoverOnly?: boolean }) {
  const lang = useRegionLocale();
  const { hourCycle } = useClock();
  const shortLabel = formatMessageTime(at, undefined, lang, hourCycle);
  const fullLabel = formatMessageTimeFull(at, lang, hourCycle);
  return (
    <Tooltip content={fullLabel} side="bottom" xstyle={styles.msgTimeTooltip}>
      <time dateTime={new Date(at).toISOString()} {...stylex.props(styles.msgTime, hoverOnly && styles.msgTimeHover)}>
        {shortLabel}
      </time>
    </Tooltip>
  );
}

/** What a person can do with a message of theirs until the model has read it. */
export interface QueuedActions {
  /** Takes it back into the composer. */
  readonly edit: (item: QueuedMessage) => void;
  readonly withdraw: (item: QueuedMessage) => void;
}

interface UserItemProps {
  entry: UserEntryLike;
  client: GookoClient;
  askedQuestions?: readonly AskQuestion[];
  itemId?: string;
  highlighted?: boolean;
  /** Not with the agent yet: drawn faded, this line in place of the time and copy. */
  pendingNote?: string;
  /** In the agent's queue, not read yet: its person can still take it back. */
  queued?: QueuedMessage;
  queuedActions?: QueuedActions;
  onSelectConversation?: (id: string) => void;
}

function UserFooter({ at, text }: { at: number | undefined; text: string }) {
  const canCopy = Boolean(text.trim());
  if (at === undefined && !canCopy) return null;
  return (
    <div {...stylex.props(styles.msgUserFooter)}>
      {at !== undefined && <MessageTimestamp at={at} />}
      {canCopy && <MessageCopy text={text} />}
    </div>
  );
}

/** Beside each other and quiet as copy and quote are, in their place: the message stays where it is once it is read. */
function QueuedFooter({ item, actions }: { item: QueuedMessage; actions: QueuedActions }) {
  const t = useT();
  return (
    <div {...stylex.props(styles.msgUserFooter)}>
      <Tooltip content={t("queue.edit")} side="bottom">
        <IconButton icon={IconPencil} label={t("queue.edit")} title="" size="sm" onClick={() => actions.edit(item)} />
      </Tooltip>
      <Tooltip content={t("queue.delete")} side="bottom">
        <IconButton icon={IconTrashCan} label={t("queue.delete")} title="" size="sm" onClick={() => actions.withdraw(item)} />
      </Tooltip>
    </div>
  );
}

/**
 * Who wrote the message to this agent, and folded beside the name what its person said that led to it. The brief is what
 * the agent works from, so it is the one that shows; the words are there to check it against.
 */
function SenderLine({
  sender,
  said = [],
  itemId,
  highlighted,
  onSelectConversation,
}: Pick<UserItemProps, "itemId" | "highlighted" | "onSelectConversation"> & { sender: QueuedSender; said?: readonly string[] }) {
  const t = useT();
  const [open, setOpen] = usePersistedOpen(itemId ? `user:${itemId}:said` : undefined);
  const [everOpened, setEverOpened] = useState(open);
  if (open && !everOpened) setEverOpened(true);
  const folds = said.length > 0;
  // A search finds these words too.
  useEffect(() => {
    if (highlighted && folds) setOpen(true);
  }, [highlighted, folds, setOpen]);
  const eyebrow = <UserSenderEyebrow sender={sender} onSelectConversation={onSelectConversation} />;
  if (!folds) return eyebrow;
  return (
    <div {...stylex.props(styles.msgSender)}>
      <div {...stylex.props(styles.msgSenderLine)}>
        {eyebrow}
        <span aria-hidden="true">·</span>
        <TextButton open={open} onClick={() => setOpen((v) => !v)} xstyle={styles.msgSaidToggle}>
          {t("chat.ownWords")}
        </TextButton>
      </div>
      <Fold open={open}>
        {everOpened && (
          <div {...stylex.props(styles.msgSaid)}>
            {said.map((words, index) => (
              <div key={index} {...stylex.props(styles.msgUser, styles.msgUserText)}>
                <BubbleText text={words} />
              </div>
            ))}
          </div>
        )}
      </Fold>
    </div>
  );
}

export const UserItem = memo(function UserItem({
  entry,
  client,
  askedQuestions,
  itemId,
  highlighted,
  pendingNote,
  queued,
  queuedActions,
  onSelectConversation,
}: UserItemProps) {
  const t = useT();
  const sender: QueuedSender | undefined = entry.peer
    ? { kind: "assistant", id: entry.peer.id, conversationId: entry.peer.conversationId, name: entry.peer.name }
    : undefined;
  const userText = entry.text;
  const files = entry.files ?? [];
  const answers = entry.answers ?? [];
  const canCopy = Boolean(userText.trim());
  const showAttachments = files.length > 0;
  const hasPreview = Boolean(askedQuestions && askedQuestions.length > 0);
  const answerBubble =
    answers.length > 0 ? (
      <div {...stylex.props(styles.msgUser, styles.msgAnswerCard, hasPreview && styles.msgAnswerCardHoverable)} tabIndex={hasPreview ? 0 : undefined}>
        <dl {...stylex.props(styles.msgAnswerList)}>
          {answers.map((item, idx) => (
            <div key={idx} {...stylex.props(styles.msgAnswerItem)}>
              <dt {...stylex.props(styles.msgAnswerDt)}>{item.header || item.question}</dt>
              <dd {...stylex.props(styles.msgAnswerDd, isSkippedAnswer(item) && styles.msgAnswerDdSkipped)}>{item.answer}</dd>
            </div>
          ))}
        </dl>
      </div>
    ) : null;
  return (
    <article
      aria-label={sender?.name ?? t("search.roleUser")}
      {...stylex.props(
        styles.msgUserWrap,
        highlighted && styles.msgJumpHighlight,
        highlighted && styles.msgJumpHighlightBubble,
        pendingNote !== undefined && styles.msgPending,
        queued && styles.msgUnread,
        messageHoverMarker,
      )}
      aria-description={queued && t("queue.steerPending")}
      data-ui-message=""
      data-item-id={itemId}
    >
      {sender && <SenderLine sender={sender} said={entry.said} itemId={itemId} highlighted={highlighted} onSelectConversation={onSelectConversation} />}
      {entry.quote && <QuotedPassage quote={entry.quote} />}
      {showAttachments && <UserAttachments client={client} files={files} />}
      {answerBubble ? (
        <div {...stylex.props(styles.msgUserRow)}>
          {hasPreview && askedQuestions ? (
            <HoverCard
              side="top"
              align="end"
              offset={8}
              openDelay={220}
              closeDelay={180}
              width={344}
              xstyle={styles.askPreviewCard}
              content={<AskPreviewContent questions={askedQuestions} answers={answers} />}
            >
              {answerBubble}
            </HoverCard>
          ) : (
            answerBubble
          )}
        </div>
      ) : (
        canCopy && (
          <div {...stylex.props(styles.msgUserRow)}>
            <CollapsibleUserBubble text={userText} fromAssistant={Boolean(sender)} highlighted={highlighted} stateKey={itemId ? `user:${itemId}` : undefined} />
          </div>
        )
      )}
      {pendingNote !== undefined && (
        <div {...stylex.props(styles.msgPendingNote)} role="status">
          {pendingNote}
        </div>
      )}
      {queued && queuedActions && isOwnWords(queued) && <QueuedFooter item={queued} actions={queuedActions} />}
      {(pendingNote ?? queued) === undefined && <UserFooter at={entry.timestamp} text={userText} />}
    </article>
  );
});
