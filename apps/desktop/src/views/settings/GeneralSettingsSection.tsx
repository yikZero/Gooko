// Settings → General: local preferences on this computer — Appearance and Interaction. About you, reply language, and
// Memory live under Profile and Memory & tasks; host-level controls (keep awake, HTTP proxy) live under Computer & devices.

import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";
import { Card, CardRow, RowText } from "@/components/ui/Card";
import { Switch } from "@/components/ui/Switch";
import type { GookoClient } from "../../client.ts";
import { LanguageSelect } from "../../components/LanguageSelect.tsx";
import { useT } from "../../i18n.ts";
import { setLinkPreviews, useLinkPreviews } from "../../linkPreviews.ts";
import { applyPointer, POINTER_KEY, setThemeMode, useThemeMode } from "../../theme.ts";
import { SettingsPageHeader, SettingsSectionHeader } from "./SettingsHeader.tsx";
import { SetupChecklist, useRemainingSetupSteps } from "./SetupChecklist.tsx";
import { settingsStyles } from "./settings.styles.ts";
import { ThemePicker } from "./ThemePicker.tsx";

export interface GeneralSettingsSectionProps {
  client: GookoClient;
}

export function GeneralSettingsSection({ client }: GeneralSettingsSectionProps) {
  const t = useT();
  const themeLabelId = useId();
  const theme = useThemeMode();
  const [pointer, setPointer] = useState(() => localStorage.getItem(POINTER_KEY) === "1");
  const linkPreviews = useLinkPreviews();
  const hasChecklist = useRemainingSetupSteps(client).left.length > 0;

  return (
    <>
      <SettingsPageHeader title={t("settings.general")} description={hasChecklist ? undefined : t("settings.generalSub")} />
      <SetupChecklist client={client} />

      <SettingsSectionHeader title={t("settings.appearanceSection")} description={hasChecklist ? t("settings.generalSub") : undefined} first={!hasChecklist} />
      <Card as="section" flush xstyle={settingsStyles.card} aria-label={t("settings.appearanceSection")}>
        <CardRow roomy xstyle={styles.themeRow}>
          <RowText titleId={themeLabelId} title={t("settings.theme")} />
          <ThemePicker value={theme} onChange={setThemeMode} labelledBy={themeLabelId} />
        </CardRow>
        <CardRow roomy>
          <RowText title={t("settings.language")} />
          <LanguageSelect labeled xstyle={settingsStyles.selectLang} />
        </CardRow>
      </Card>

      <SettingsSectionHeader title={t("settings.interactionSection")} />
      <Card as="section" flush xstyle={settingsStyles.card} aria-label={t("settings.interactionSection")}>
        <CardRow roomy>
          <RowText title={t("settings.linkPreviews")} description={t("settings.linkPreviewsHint")} />
          <span {...stylex.props(settingsStyles.control)}>
            <Switch aria-label={t("settings.linkPreviews")} checked={linkPreviews} onCheckedChange={setLinkPreviews} />
          </span>
        </CardRow>
        <CardRow roomy>
          <RowText title={t("settings.pointer")} />
          <span {...stylex.props(settingsStyles.control)}>
            <Switch
              aria-label={t("settings.pointer")}
              checked={pointer}
              onCheckedChange={(next) => {
                setPointer(next);
                localStorage.setItem(POINTER_KEY, next ? "1" : "0");
                applyPointer(next);
              }}
            />
          </span>
        </CardRow>
      </Card>
    </>
  );
}

const styles = stylex.create({
  themeRow: {
    paddingTop: 16,
    paddingBottom: 16,
  },
});
