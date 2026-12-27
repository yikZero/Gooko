// Settings → Automatic features: what Gooko does without being asked, each person's own to turn on or off.
import * as stylex from "@stylexjs/stylex";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Switch } from "@/components/ui/Switch";
import type { SettingsChange, SettingsSnapshot } from "../../../../../src/shared/rpc-results.ts";
import type { GookoClient } from "../../client.ts";
import { type PlainMessageKey, useT } from "../../i18n.ts";
import { MemoryFlowStrip } from "./MemoryFlowStrip.tsx";
import { SettingsPageHeader, SettingsSectionHeader } from "./SettingsHeader.tsx";
import { CardSkeleton } from "./SettingsSkeletons.tsx";
import { settingsStyles } from "./settings.styles.ts";
import { useHasOtherPeople } from "./useHasOtherPeople.ts";
import type { SettingsSnapshotController } from "./useSettingsSnapshot.ts";

type Feature = "memoryCapture" | "memoryRecall" | "memoryDream" | "autoFollowPrs" | "settleCheck" | "suggestions";

const GROUPS: readonly {
  readonly title: PlainMessageKey;
  readonly rows: readonly { readonly key: Feature; readonly title: PlainMessageKey; readonly hint: PlainMessageKey }[];
}[] = [
  {
    title: "settings.memorySection",
    rows: [
      { key: "memoryCapture", title: "settings.memoryCapture", hint: "settings.memoryCaptureHint" },
      { key: "memoryRecall", title: "settings.memoryRecall", hint: "settings.memoryRecallHint" },
      { key: "memoryDream", title: "settings.memoryDream", hint: "settings.memoryDreamHint" },
    ],
  },
  {
    title: "settings.automaticTasks",
    rows: [
      { key: "suggestions", title: "settings.suggestions", hint: "settings.suggestionsHint" },
      { key: "settleCheck", title: "settings.settleCheck", hint: "settings.settleCheckHint" },
      { key: "autoFollowPrs", title: "settings.autoFollowPrs", hint: "settings.autoFollowPrsHint" },
    ],
  },
];

const isOn = (snapshot: SettingsSnapshot, key: Feature) => (key === "autoFollowPrs" ? snapshot.autoFollowPrs : snapshot.settings[key].enabled);
const change = (key: Feature, enabled: boolean): SettingsChange => ({ [key]: key === "autoFollowPrs" ? enabled : { enabled } });

export function AutomaticSettingsSection({
  client,
  controller,
  loadError,
}: {
  client: GookoClient;
  controller: SettingsSnapshotController;
  loadError: ReactNode;
}) {
  const t = useT();
  const { snapshot, loading, enqueuePatch, patchServer } = controller;
  const hasOthers = useHasOtherPeople(client);
  // What was just switched, while it is being saved.
  const [picked, setPicked] = useState<Partial<Record<Feature, boolean>>>({});
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const save = async (key: Feature, enabled: boolean) => {
    setPicked((cur) => ({ ...cur, [key]: enabled }));
    try {
      await enqueuePatch(() => patchServer(change(key, enabled)));
    } finally {
      if (mountedRef.current) setPicked(({ [key]: _done, ...rest }) => rest);
    }
  };
  const on = (key: Feature) => picked[key] ?? (snapshot !== undefined && isOn(snapshot, key));

  return (
    <>
      <SettingsPageHeader title={t("settings.automatic")} description={t(hasOthers ? "settings.automaticSubShared" : "settings.automaticSub")} />
      {!snapshot && loadError}
      {(snapshot || loading) &&
        GROUPS.map((group, i) => (
          <section key={group.title} aria-label={t(group.title)}>
            <SettingsSectionHeader title={t(group.title)} first={i === 0} />
            {!snapshot ? (
              <CardSkeleton rows={3} variant="toggle" label={t("chat.loading")} />
            ) : (
              <div {...stylex.props(settingsStyles.card)}>
                {group.title === "settings.memorySection" && (
                  <MemoryFlowStrip states={{ memoryCapture: on("memoryCapture"), memoryRecall: on("memoryRecall"), memoryDream: on("memoryDream") }} />
                )}
                {group.rows.map((row, index) => (
                  <div key={row.key} {...stylex.props(settingsStyles.row, index > 0 && settingsStyles.rowDivider)}>
                    <span {...stylex.props(settingsStyles.label)}>
                      <b {...stylex.props(settingsStyles.labelTitle)}>{t(row.title)}</b>
                      <small {...stylex.props(settingsStyles.labelDesc)}>{t(row.hint)}</small>
                    </span>
                    <span {...stylex.props(settingsStyles.control)}>
                      <Switch
                        aria-label={t(row.title)}
                        checked={on(row.key)}
                        disabled={picked[row.key] !== undefined}
                        onCheckedChange={(next) => void save(row.key, next)}
                      />
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        ))}
    </>
  );
}
