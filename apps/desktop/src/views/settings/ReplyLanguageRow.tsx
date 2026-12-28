// Settings → Profile → About you: the language this person's assistants and sessions answer in. Their own; automatic
// (nothing stored) follows the language they write in.
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import { Select } from "@/components/ui/Select";
import { useT } from "../../i18n.ts";
import { settingsStyles } from "./settings.styles.ts";
import { replyLanguageChoices } from "./settingsRules.ts";
import type { SettingsSnapshotController } from "./useSettingsSnapshot.ts";

const styles = stylex.create({
  // Clear of the words under the field before it.
  apart: { marginTop: 24 },
});

export function ReplyLanguageRow({ controller }: { controller: SettingsSnapshotController }) {
  const t = useT();
  const { snapshot, enqueuePatch, patchServer } = controller;
  // What was just picked, while it is being saved.
  const [picked, setPicked] = useState<string>();
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const { value, options } = replyLanguageChoices(snapshot?.replyLanguage, t("settings.replyLanguageAutomatic"));
  const save = async (next: string) => {
    if (next === value) return;
    setPicked(next);
    try {
      // "" goes back to the language they write in.
      await enqueuePatch(() => patchServer({ replyLanguage: next }));
    } finally {
      if (mountedRef.current) setPicked(undefined);
    }
  };

  return (
    <section {...stylex.props(settingsStyles.card, styles.apart)} aria-label={t("settings.replyLanguage")}>
      <div {...stylex.props(settingsStyles.row)}>
        <span {...stylex.props(settingsStyles.label)}>
          <b {...stylex.props(settingsStyles.labelTitle)}>{t("settings.replyLanguage")}</b>
        </span>
        <Select
          xstyle={settingsStyles.field}
          aria-label={t("settings.replyLanguage")}
          value={picked ?? value}
          disabled={picked !== undefined}
          options={options}
          onChange={(next) => void save(next)}
        />
      </div>
    </section>
  );
}
