import * as stylex from "@stylexjs/stylex";
import { Badge } from "@/components/ui/Badge";
import type { ConnectionStatus } from "../client.ts";
import { connectionStatusKey, connectionTone } from "../format.ts";
import { useT } from "../i18n.ts";
import { shellStyles } from "./shell.styles.ts";

/** In a page's head while the sidebar, which says it otherwise, is folded away: that the server is not reached. Opens Settings → Devices. */
export function ConnectionBadge({ status, paused, onOpen }: { status: ConnectionStatus; paused: boolean; onOpen: () => void }) {
  const t = useT();
  return (
    <button type="button" {...stylex.props(shellStyles.noDrag, shellStyles.badgeButton)} onClick={onOpen}>
      <Badge size="sm" tone={connectionTone(status)} dot>
        {t(connectionStatusKey(status, paused))}
      </Badge>
    </button>
  );
}
