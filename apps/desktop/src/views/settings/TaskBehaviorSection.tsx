// Settings → Projects → Task behavior: automatic PR follow-up and the review before a task finishes, each person's own.
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import { Switch } from "@/components/ui/Switch";
import { useT } from "../../i18n.ts";
import { SettingsSectionHeader } from "./SettingsHeader.tsx";
import { CardSkeleton } from "./SettingsSkeletons.tsx";
import { settingsStyles } from "./settings.styles.ts";
import type { SettingsSnapshotController } from "./useSettingsSnapshot.ts";

export function TaskBehaviorSection({ controller }: { controller: SettingsSnapshotController }) {
  const t = useT();
  const { snapshot, loading, enqueuePatch, patchServer } = controller;
  const [prPicked, setPrPicked] = useState<boolean | undefined>(undefined);
  const [settlePicked, setSettlePicked] = useState<boolean | undefined>(undefined);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  if (!snapshot) {
    if (!loading) return null;
    return (
      <>
        <SettingsSectionHeader title={t("settings.taskBehaviorSection")} />
        <CardSkeleton rows={2} variant="toggle" label={t("chat.loading")} />
      </>
    );
  }

  const saveAutoFollowPrs = async (next: boolean) => {
    setPrPicked(next);
    try {
      await enqueuePatch(() => patchServer({ autoFollowPrs: next }));
    } finally {
      if (mountedRef.current) setPrPicked(undefined);
    }
  };

  const saveSettleCheck = async (enabled: boolean) => {
    setSettlePicked(enabled);
    try {
      await enqueuePatch(() => patchServer({ settleCheck: { enabled } }));
    } finally {
      if (mountedRef.current) setSettlePicked(undefined);
    }
  };

  return (
    <>
      <SettingsSectionHeader title={t("settings.taskBehaviorSection")} />
      <section {...stylex.props(settingsStyles.card)} aria-label={t("settings.taskBehaviorSection")}>
        <div {...stylex.props(settingsStyles.row)}>
          <span {...stylex.props(settingsStyles.label)}>
            <b {...stylex.props(settingsStyles.labelTitle)}>{t("settings.autoFollowPrs")}</b>
            <small {...stylex.props(settingsStyles.labelDesc)}>{t("settings.autoFollowPrsHint")}</small>
          </span>
          <span {...stylex.props(settingsStyles.control)}>
            <Switch
              aria-label={t("settings.autoFollowPrs")}
              checked={prPicked ?? snapshot.autoFollowPrs}
              disabled={prPicked !== undefined}
              onCheckedChange={(next) => void saveAutoFollowPrs(next)}
            />
          </span>
        </div>
        <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider)}>
          <span {...stylex.props(settingsStyles.label)}>
            <b {...stylex.props(settingsStyles.labelTitle)}>{t("settings.settleCheck")}</b>
            <small {...stylex.props(settingsStyles.labelDesc)}>{t("settings.settleCheckHint")}</small>
          </span>
          <span {...stylex.props(settingsStyles.control)}>
            <Switch
              aria-label={t("settings.settleCheck")}
              checked={settlePicked ?? snapshot.settings.settleCheck.enabled}
              disabled={settlePicked !== undefined}
              onCheckedChange={(next) => void saveSettleCheck(next)}
            />
          </span>
        </div>
      </section>
    </>
  );
}
