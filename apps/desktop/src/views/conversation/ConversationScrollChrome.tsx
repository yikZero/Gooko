// Isolated floating scroll chrome (top history spinner, jump-to-bottom button, anchor return pill).
// Owns `awaySince` and `nearTop` state locally so scrolling past thresholds never re-renders the heavy message list.

import * as stylex from "@stylexjs/stylex";
import { memo, type RefObject, useEffect, useImperativeHandle, useState } from "react";
import { Dot } from "@/components/ui/Dot";
import { Spinner } from "@/components/ui/Spinner";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconArrowDown } from "@/icons/central";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { conversationStyles as styles } from "./conversation.styles.ts";

export interface ScrollChromeHandle {
  /** `awaySince`: the newest entry the reader saw before leaving the bottom; undefined at the bottom. */
  setScrollState(awaySince: number | undefined, nearTop: boolean): void;
  setAway(awaySince: number | undefined): void;
  reset(): void;
}

export const ConversationScrollChrome = memo(function ConversationScrollChrome({
  chromeRef,
  loadingHistory,
  anchorHasNewer,
  streaming,
  lastSeq,
  onScrollToBottom,
}: {
  chromeRef: RefObject<ScrollChromeHandle | null>;
  loadingHistory: boolean;
  anchorHasNewer?: boolean;
  streaming: boolean;
  /** The newest entry of the conversation. */
  lastSeq: number;
  onScrollToBottom: () => void;
}) {
  const t = useT();
  const [awaySince, setAway] = useState<number>();
  const away = awaySince !== undefined;
  const news = streaming || (away && lastSeq > awaySince);
  const [nearTop, setNearTop] = useState(false);
  const [showTopLoader, setShowTopLoader] = useState(false);

  useImperativeHandle(
    chromeRef,
    () => ({
      setScrollState(nextAwaySince, nextNearTop) {
        setAway(nextAwaySince);
        setNearTop((prev) => (prev === nextNearTop ? prev : nextNearTop));
      },
      setAway,
      reset() {
        setAway(undefined);
        setNearTop(false);
      },
    }),
    [],
  );

  // Delay the floating top spinner so local SQLite hits (~1ms) and fast prefetches remain completely invisible.
  useEffect(() => {
    if (!loadingHistory || !nearTop) {
      setShowTopLoader(false);
      return;
    }
    const timer = setTimeout(() => setShowTopLoader(true), 180);
    return () => clearTimeout(timer);
  }, [loadingHistory, nearTop]);

  return (
    <>
      {showTopLoader && (
        <div {...stylex.props(styles.earlierOverlay)} role="status" aria-live="polite" aria-label={t("chat.loading")}>
          <Spinner size={13} />
        </div>
      )}
      {anchorHasNewer ? (
        <button type="button" {...stylex.props(styles.anchorReturnPill)} onClick={onScrollToBottom}>
          <Icon icon={IconArrowDown} />
          <span>{t("search.backToLatest")}</span>
          {streaming && <Dot tone="new" xstyle={styles.jumpBottomDot} />}
        </button>
      ) : (
        // Always mounted so it fades out as well as in; `inert` keeps the hidden one out of Tab order and a11y tree.
        <Tooltip content={news ? t("chat.newMessages") : t("chat.jumpBottom")} side="top" disabled={!away}>
          <button
            type="button"
            {...stylex.props(styles.jumpBottom, !away && styles.jumpBottomHidden)}
            data-news={news || undefined}
            aria-label={news ? t("chat.newMessages") : t("chat.jumpBottom")}
            inert={!away}
            onClick={onScrollToBottom}
          >
            <Icon icon={IconArrowDown} />
            {news && <Dot tone="new" xstyle={styles.jumpBottomDot} />}
          </button>
        </Tooltip>
      )}
    </>
  );
});
