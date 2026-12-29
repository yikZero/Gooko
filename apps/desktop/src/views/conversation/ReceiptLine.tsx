// What a turn kept for good, as a quiet line under it: gray words that open the thing's settings page. What changed in it
// is in the card over the line.
import * as stylex from "@stylexjs/stylex";
import { HoverCard } from "@/components/ui/HoverCard";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconChevronRightMedium } from "@/icons/central";
import type { GookoClient } from "../../client.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import type { SettingsSection } from "../../navigation.ts";
import { type MaintenanceReceipt, receiptCard, receiptLabel } from "../../receipts.ts";
import { conversationStyles as styles } from "./conversation.styles.ts";
import { ReceiptPreviewContent, receiptIcon } from "./PreviewCards.tsx";

export function ReceiptLine({
  receipt,
  client,
  onOpenSettings,
}: {
  receipt: MaintenanceReceipt;
  client: GookoClient;
  onOpenSettings?: (section: SettingsSection) => void;
}) {
  const t = useT();
  const { section } = receipt;
  const open = section && onOpenSettings ? () => onOpenSettings(section) : undefined;
  const card = receiptCard(receipt);
  const words = (
    <>
      <Icon icon={receiptIcon(receipt.kind)} className={stylex.props(styles.receiptLineIcon).className} />
      <span {...stylex.props(styles.receiptPillText)}>{receiptLabel(t, receipt)}</span>
      {open && <Icon icon={IconChevronRightMedium} size={12} className={stylex.props(styles.receiptLineArrow).className} />}
    </>
  );
  // A button also when it opens nothing: the card over it then comes with the keyboard too.
  const line =
    open || card ? (
      <button type="button" {...stylex.props(styles.receiptLine, styles.receiptLineLive)} onClick={open}>
        {words}
      </button>
    ) : (
      <span {...stylex.props(styles.receiptLine)}>{words}</span>
    );
  if (card) {
    return (
      <HoverCard
        side="top"
        align="start"
        offset={4}
        openDelay={240}
        closeDelay={180}
        // Fields are as wide as they need; a text or a diff has the whole width.
        width={card.changes ? undefined : 360}
        xstyle={styles.receiptPreviewCard}
        content={<ReceiptPreviewContent receipt={receipt} client={client} />}
      >
        {line}
      </HoverCard>
    );
  }
  return receipt.detail ? <Tooltip content={receipt.detail}>{line}</Tooltip> : line;
}
