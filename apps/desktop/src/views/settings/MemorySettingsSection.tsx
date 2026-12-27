// Settings → Profile & memory → Memory: the memory work that runs on the model in the background (remembering from
// conversations, bringing up related memories, the daily tidy-up). Each person's own.
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import { Switch } from "@/components/ui/Switch";
import { type PlainMessageKey, useT } from "../../i18n.ts";
import { MemoryFlowStrip } from "./MemoryFlowStrip.tsx";
import { SettingsSectionHeader } from "./SettingsHeader.tsx";
import { CardSkeleton } from "./SettingsSkeletons.tsx";
import { settingsStyles } from "./settings.styles.ts";
import { MEMORY_SWITCH_KEYS, type MemorySwitchKey } from "./settingsRules.ts";
import type { SettingsSnapshotController } from "./useSettingsSnapshot.ts";

const TEXT: Record<MemorySwitchKey, { readonly title: PlainMessageKey; readonly hint: PlainMessageKey }> = {
  memoryCapture: { title: "settings.memoryCapture", hint: "settings.memoryCaptureHint" },
  memoryRecall: { title: "settings.memoryRecall", hint: "settings.memoryRecallHint" },
  memoryDream: { title: "settings.memoryDream", hint: "settings.memoryDreamHint" },
};

export function MemorySettingsSection({ controller }: { controller: SettingsSnapshotController }) {
  const t = useT();
  const { snapshot, loading, enqueuePatch, patchServer } = controller;
  // What was just switched, while it is being saved.
  const [picked, setPicked] = useState<Partial<Record<MemorySwitchKey, boolean>>>({});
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
        <SettingsSectionHeader title={t("settings.memorySection")} />
        <CardSkeleton rows={3} variant="toggle" label={t("chat.loading")} />
      </>
    );
  }

  const save = async (key: MemorySwitchKey, enabled: boolean) => {
    setPicked((cur) => ({ ...cur, [key]: enabled }));
    try {
      await enqueuePatch(() => patchServer({ [key]: { enabled } }));
    } finally {
      if (mountedRef.current) setPicked(({ [key]: _, ...rest }) => rest);
    }
  };

  const states = Object.fromEntries(MEMORY_SWITCH_KEYS.map((key) => [key, picked[key] ?? snapshot.settings[key].enabled])) as Record<MemorySwitchKey, boolean>;

  return (
    <>
      <SettingsSectionHeader title={t("settings.memorySection")} />
      <section {...stylex.props(settingsStyles.card)} aria-label={t("settings.memorySection")}>
        <MemoryFlowStrip states={states} />
        {MEMORY_SWITCH_KEYS.map((key, index) => (
          <div key={key} {...stylex.props(settingsStyles.row, index > 0 && settingsStyles.rowDivider)}>
            <span {...stylex.props(settingsStyles.label)}>
              <b {...stylex.props(settingsStyles.labelTitle)}>{t(TEXT[key].title)}</b>
              <small {...stylex.props(settingsStyles.labelDesc)}>{t(TEXT[key].hint)}</small>
            </span>
            <span {...stylex.props(settingsStyles.control)}>
              <Switch
                aria-label={t(TEXT[key].title)}
                checked={states[key]}
                disabled={picked[key] !== undefined}
                onCheckedChange={(next) => void save(key, next)}
              />
            </span>
          </div>
        ))}
      </section>
    </>
  );
}
