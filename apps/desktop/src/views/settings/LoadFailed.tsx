import type * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Card, CardRow, RowText } from "@/components/ui/Card";
import { useT } from "../../i18n.ts";
import { settingsStyles } from "./settings.styles.ts";

/** In place of a page or a list of Settings that did not load: why, and a way to ask again. */
export function LoadFailed({ title, error, onRetry, xstyle }: { title?: string; error: ReactNode; onRetry: () => void; xstyle?: stylex.StyleXStyles }) {
  const t = useT();
  return (
    <Card as="section" flush xstyle={[settingsStyles.card, xstyle]}>
      <CardRow roomy>
        <RowText title={title ?? t("settings.loadFailed")} error={error} />
        <Button size="sm" variant="secondary" onClick={onRetry}>
          {t("settings.retry")}
        </Button>
      </CardRow>
    </Card>
  );
}
