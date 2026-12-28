// Updates & about: this app's and the server's updates, then the server's own health checks (src/setup/doctor.ts)
// and a diagnostics file to share when asking for help, both the owner's. Then everyone's own data to take away, and
// last the licenses of what the app is built with.

import * as stylex from "@stylexjs/stylex";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Card, CardRow, RowLine, RowText } from "@/components/ui/Card";
import { Dot, type DotTone } from "@/components/ui/Dot";
import { toast } from "@/components/ui/Toaster";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconArrowRotateClockwise } from "@/icons/central";
import { sharedStyles } from "@/theme/shared.styles";
import { colors } from "@/theme/tokens.stylex";
import type { DoctorCheck } from "../../../../../src/setup/types.ts";
import { type GookoClient, useClient } from "../../client.ts";
import { checkForDesktopUpdate, useDesktopUpdate } from "../../desktopUpdate.ts";
import { saveBlob } from "../../files/fileSource.ts";
import { useHostPlace } from "../../hostPlace.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { errorText } from "../../requestError.ts";
import { AppUpdateRows } from "./AppUpdateRows.tsx";
import { DataExportRow, DataExportRowSkeleton, useExportOffer } from "./DataExportRow.tsx";
import { settingsKeys, useQueryErrorNotice } from "./queries.ts";
import { ServerUpdateRow, useServerUpdate } from "./ServerUpdateRow.tsx";
import { SettingsPageHeader, SettingsSectionHeader } from "./SettingsHeader.tsx";
import { CardSkeleton } from "./SettingsSkeletons.tsx";
import { settingsStyles } from "./settings.styles.ts";
import { checkTone, splitChecks } from "./settingsRules.ts";

const local = stylex.create({
  checkTitle: { display: "inline-flex", alignItems: "center", gap: 8 },
  hint: { userSelect: "text", color: colors.text },
  last: { marginTop: 32 },
});

/** `info`, a missing optional tool, has no color of health. */
const CHECK_DOT = { ok: "ok", warn: "wait", fail: "wait", info: "idle" } as const satisfies Record<ReturnType<typeof checkTone>, DotTone>;

function CheckDot({ tone }: { tone: ReturnType<typeof checkTone> }) {
  const t = useT();
  return (
    <span role="img" aria-label={t(`about.level.${tone}`)}>
      <Dot tone={CHECK_DOT[tone]} />
    </span>
  );
}

const toastError = (error: unknown) => {
  toast.error(errorText(error));
};

function SystemStatus({ client }: { client: GookoClient }) {
  const t = useT();
  const checksQuery = useQuery({
    queryKey: settingsKeys.doctor,
    queryFn: async () => (await client.request("setup.diagnose")).checks,
  });
  const checks = checksQuery.data;
  const checking = checksQuery.isFetching;
  const check = () => void checksQuery.refetch();
  useQueryErrorNotice(checksQuery, toastError);
  const [exporting, setExporting] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const { attention, details } = splitChecks(checks ?? []);
  const { isLocal, host } = useHostPlace(client);
  const hinted = [...attention, ...(detailsOpen ? details : [])].some((c) => c.hint);

  const checkRow = (c: DoctorCheck) => {
    const tone = checkTone(c);
    return (
      <CardRow key={c.id} roomy>
        <RowText
          title={
            <>
              <CheckDot tone={tone} />
              {c.title}
            </>
          }
          titleXstyle={local.checkTitle}
          description={c.detail}
          descriptionXstyle={sharedStyles.mono}
        >
          {c.hint && <RowLine xstyle={local.hint}>{c.hint}</RowLine>}
        </RowText>
      </CardRow>
    );
  };

  const exportFile = async () => {
    setExporting(true);
    try {
      const { diagnostics } = await client.request("setup.diagnose", { export: true });
      saveBlob(new Blob([diagnostics ?? ""], { type: "application/json" }), `gooko-diagnostics-${new Date().toISOString().slice(0, 10)}.json`);
    } catch (reason) {
      toast.error(errorText(reason));
    } finally {
      setExporting(false);
    }
  };

  const detailsButton = details.length > 0 && (
    <span {...stylex.props(settingsStyles.control)}>
      <Button size="sm" variant="ghost" aria-expanded={detailsOpen} onClick={() => setDetailsOpen((v) => !v)}>
        {detailsOpen ? t("about.hideDetails") : t("about.showDetails")}
      </Button>
    </span>
  );

  return (
    <>
      <SettingsSectionHeader
        title={isLocal ? t("about.statusTitle") : t("about.statusOn", { host })}
        description={!isLocal && hinted ? t("about.commandsOn", { host }) : undefined}
        action={
          <>
            <Button size="sm" variant="secondary" loading={checking} icon={<Icon icon={IconArrowRotateClockwise} />} onClick={check}>
              {t("about.statusCheck")}
            </Button>
            <Tooltip content={t("about.exportHint")} side="bottom" align="end">
              <Button size="sm" variant="secondary" loading={exporting} onClick={() => void exportFile()}>
                {t("about.export")}
              </Button>
            </Tooltip>
          </>
        }
      />
      {!checks ? (
        <CardSkeleton rows={1} label={t("chat.loading")} />
      ) : (
        <Card as="section" flush xstyle={settingsStyles.card} aria-label={t("about.statusTitle")}>
          {/* What needs the person always shows; the rest (in the server's own words) waits behind "Show details". */}
          {attention.length === 0 && (
            <CardRow roomy>
              <RowText
                title={
                  <>
                    <CheckDot tone="ok" />
                    {t("about.allGood")}
                  </>
                }
                titleXstyle={local.checkTitle}
              />
              {detailsButton}
            </CardRow>
          )}
          {attention.map(checkRow)}
          {attention.length > 0 && detailsButton && <CardRow roomy>{detailsButton}</CardRow>}
          {detailsOpen && details.map(checkRow)}
        </Card>
      )}
    </>
  );
}

function LicensesRow({ openNotices }: { openNotices: () => Promise<boolean> }) {
  const t = useT();
  const open = async () => {
    if (!(await openNotices())) toast.error(t("update.licensesFailed"));
  };
  return (
    <CardRow roomy>
      <RowText title={t("update.licenses")} />
      <span {...stylex.props(settingsStyles.control)}>
        <Button size="sm" variant="secondary" onClick={() => void open()}>
          {t("update.licensesOpen")}
        </Button>
      </span>
    </CardRow>
  );
}

export function AboutSettingsSection({ client }: { client: GookoClient }) {
  const t = useT();
  const role = useClient(client, () => client.selfInfo?.user.role);
  const update = useDesktopUpdate();
  const serverUpdate = useServerUpdate(client, role !== "member");
  const { data: exportOffer, isPending: exportPending } = useExportOffer();
  const openNotices = window.gooko?.openThirdPartyNotices;
  // "Up to date" is true of now, not of the last periodic check.
  useEffect(() => void checkForDesktopUpdate(true), []);
  return (
    <>
      <SettingsPageHeader title={t("settings.about")} />
      {(update || serverUpdate.shown) && (
        <>
          <SettingsSectionHeader title={t("update.sectionTitle")} first />
          <Card as="section" flush xstyle={settingsStyles.card} aria-label={t("update.sectionTitle")}>
            {update && <AppUpdateRows update={update} />}
            {serverUpdate.shown && <ServerUpdateRow client={client} update={serverUpdate} />}
          </Card>
        </>
      )}
      {role === "owner" && <SystemStatus client={client} />}
      {(exportOffer || exportPending || openNotices) && (
        <Card as="section" flush xstyle={[settingsStyles.card, local.last]}>
          {exportPending && <DataExportRowSkeleton />}
          {exportOffer && <DataExportRow client={client} offer={exportOffer} />}
          {openNotices && <LicensesRow openNotices={openNotices} />}
        </Card>
      )}
    </>
  );
}
