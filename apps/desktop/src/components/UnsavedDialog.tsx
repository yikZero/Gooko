// Asks before something written in Settings is lost (unsaved.ts): a page or a form that is left, here; the window that
// closes, in the main process, which hears of it by `beforeunload` (electron/main-runtime.ts).
import { useEffect } from "react";
import { AlertDialog } from "@/components/ui/Dialog";
import { useT } from "../i18n.ts";
import { hasUnsaved, leaveField, stay, useLeaveQuestion } from "../unsaved.ts";

export function UnsavedDialog() {
  const t = useT();
  const { open, names, go } = useLeaveQuestion();
  useEffect(() => {
    const beforeUnload = (e: BeforeUnloadEvent) => {
      if (hasUnsaved()) e.preventDefault();
      else leaveField();
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, []);
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => !next && stay()}
      title={t("settings.unsavedTitle")}
      description={t("settings.unsavedBody", { names: names.join(t("common.listJoin")) })}
      cancelLabel={t("settings.unsavedStay")}
      confirmLabel={t("settings.unsavedDiscard")}
      danger
      onConfirm={go}
    />
  );
}
