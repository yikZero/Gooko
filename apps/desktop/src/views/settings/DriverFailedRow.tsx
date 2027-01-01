// The driver is there and macOS allows it, and still it would not start: nobody knows why in advance, so the row says what
// that means and has it tried again; what the driver said is one click away, to read or to hand to an assistant.
import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";
import { Button } from "@/components/ui/Button";
import { CardRow, RowText } from "@/components/ui/Card";
import { TextButton } from "@/components/ui/TextButton";
import { colors, fontSize, lineHeight, radii, typography } from "@/theme/tokens.stylex";
import type { GookoClient } from "../../client.ts";
import { CopyButton } from "../../components/CopyButton.tsx";
import { useT } from "../../i18n.ts";
import { failureOf } from "../../requestError.ts";
import { useAutomationAction } from "./queries.ts";
import { settingsStyles } from "./settings.styles.ts";

/** Its daemon is stopped and started, and each step has a time limit of its own on the server. */
const RESTART_MS = 120_000;

export function DriverFailedRow({ client, error, owner }: { client: GookoClient; error: string; owner: boolean }) {
  const t = useT();
  const restart = useAutomationAction(() => client.request("computer.restart", {}, undefined, RESTART_MS));
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  // Answered, and this row is still here: it was tried and came to nothing.
  const again = restart.isSuccess;
  const text = !owner ? t("automation.startFailedMember") : again ? t("automation.startFailedAgain") : t("automation.startFailedHint");
  return (
    <CardRow roomy xstyle={styles.row}>
      <span {...stylex.props(styles.line)}>
        <span {...stylex.props(settingsStyles.rowMain)}>
          <RowText title={t("automation.startFailed")} description={<span role="status">{text}</span>} />
        </span>
        <span {...stylex.props(settingsStyles.control)}>
          <TextButton open={open} aria-controls={detailsId} onClick={() => setOpen((was) => !was)}>
            {t("session.details")}
          </TextButton>
          {owner && (
            <Button
              size="sm"
              variant="secondary"
              loading={restart.isPending}
              onClick={() => restart.mutate(undefined, { onError: (reason) => client.showError(failureOf(reason)) })}
            >
              {t("settings.retry")}
            </Button>
          )}
        </span>
      </span>
      {open && (
        <span id={detailsId} {...stylex.props(styles.details)}>
          <span data-selectable="" {...stylex.props(styles.said)}>
            {error}
          </span>
          <CopyButton value={error} label={t("automation.startFailedCopy")} />
        </span>
      )}
    </CardRow>
  );
}

const styles = stylex.create({
  row: { flexDirection: "column", alignItems: "stretch", gap: 8 },
  line: { display: "flex", alignItems: "center", gap: 12, minWidth: 0 },
  details: {
    display: "flex",
    alignItems: "flex-start",
    gap: 8,
    paddingBlock: 8,
    paddingInline: 10,
    borderRadius: radii.sm,
    backgroundColor: colors.hover,
  },
  said: {
    flex: 1,
    minWidth: 0,
    color: colors.text,
    fontFamily: typography.mono,
    fontSize: fontSize.code,
    lineHeight: lineHeight.code,
    overflowWrap: "anywhere",
    whiteSpace: "pre-wrap",
    userSelect: "text",
  },
});
