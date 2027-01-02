// Settings → Profile: About you (USER.md) and the reply language.
import * as stylex from "@stylexjs/stylex";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { TextArea } from "@/components/ui/TextArea";
import { useT } from "../../i18n.ts";
import { useUnsaved } from "../../unsaved.ts";
import { ReplyLanguageRow } from "./ReplyLanguageRow.tsx";
import { SettingsPageHeader, SettingsSectionHeader } from "./SettingsHeader.tsx";
import { TextAreaSkeleton } from "./SettingsSkeletons.tsx";
import { settingsStyles } from "./settings.styles.ts";
import type { SettingsSnapshotController } from "./useSettingsSnapshot.ts";

export interface PersonalizationSettingsSectionProps {
  controller: SettingsSnapshotController;
  loadError: ReactNode;
}

export function PersonalizationSettingsSection({ controller, loadError }: PersonalizationSettingsSectionProps) {
  const t = useT();
  const { snapshot, snapshotRef, loading, enqueuePatch, patchServer } = controller;

  const [userContext, setUserContext] = useState(() => snapshot?.userContext ?? "");
  const [contextWide, setContextWide] = useState(false);
  const [savingContext, setSavingContext] = useState(false);
  const [notSaved, setNotSaved] = useState(false);

  const prevContextRef = useRef<string | undefined>(snapshot ? (snapshot.userContext ?? "") : undefined);
  const submittedContextRef = useRef<string | undefined>(undefined);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!snapshot) return;
    const nextVal = snapshot.userContext ?? "";
    const prevVal = prevContextRef.current;
    const sub = submittedContextRef.current;
    setUserContext((cur) => (prevVal === undefined || cur === prevVal || (sub !== undefined && cur === sub) ? nextVal : cur));
    if (sub !== undefined && sub === nextVal) submittedContextRef.current = undefined;
    prevContextRef.current = nextVal;
  }, [snapshot]);

  const contextDirty = snapshot !== undefined && userContext !== (snapshot.userContext ?? "");
  // It saves by itself; once that failed, only here is what they wrote, also while it tries again.
  useUnsaved(contextDirty && notSaved ? t("settings.contextSection") : undefined);

  const saveUserContext = async () => {
    if (!contextDirty || savingContext) return;
    const draft = userContext;
    setSavingContext(true);
    submittedContextRef.current = draft;
    try {
      const ok = await enqueuePatch(async () => {
        const cur = snapshotRef.current;
        if (!cur || draft === (cur.userContext ?? "")) return true;
        return patchServer({ userContext: draft });
      });
      if (!ok && submittedContextRef.current === draft) submittedContextRef.current = undefined;
      if (mountedRef.current) setNotSaved(!ok);
    } finally {
      if (mountedRef.current) setSavingContext(false);
    }
  };

  return (
    <>
      <SettingsPageHeader title={t("settings.personalization")} />

      <SettingsSectionHeader title={t("settings.contextSection")} description={t("settings.contextSectionSub")} first />
      {loading ? (
        <TextAreaSkeleton label={t("chat.loading")} />
      ) : snapshot ? (
        <div {...stylex.props(settingsStyles.standaloneField)}>
          <TextArea
            aria-label={t("settings.contextSection")}
            minRows={4}
            maxRows={14}
            expandable
            expandedRows={16}
            expanded={contextWide}
            onExpandedChange={setContextWide}
            maxLength={20000}
            counter={userContext.length > 0}
            hint={contextDirty ? t("settings.contextUnsaved") : t("settings.contextAutoHint")}
            value={userContext}
            placeholder={t("settings.contextPlaceholder")}
            onChange={(e) => setUserContext(e.target.value)}
            onBlur={() => void saveUserContext()}
            onSubmitShortcut={() => void saveUserContext()}
          />
          {contextDirty && (
            <div {...stylex.props(settingsStyles.fieldFoot)}>
              <Button size="sm" loading={savingContext} onClick={() => void saveUserContext()}>
                {t("settings.save")}
              </Button>
            </div>
          )}
        </div>
      ) : (
        loadError
      )}
      {snapshot && <ReplyLanguageRow controller={controller} />}
    </>
  );
}
