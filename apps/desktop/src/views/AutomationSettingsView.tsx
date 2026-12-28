// Settings -> Browser & Computer: host-managed persistent Chrome and CuaDriver desktop control,
// keeping healthy defaults quiet (zero badge clutter) and progressively disclosing controls when enabled.

import * as stylex from "@stylexjs/stylex";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { ScopeToggle } from "@/components/ScopeToggle";
import { StatusText } from "@/components/StatusText";
import { Button } from "@/components/ui/Button";
import { Card, CardRow, RowText } from "@/components/ui/Card";
import { IconButton } from "@/components/ui/IconButton";
import { Switch } from "@/components/ui/Switch";
import { toast } from "@/components/ui/Toaster";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconArrowRotateClockwise, IconCircleInfo, IconGlobe2, IconMacbook, IconSquareArrowTopRight, IconStopCircle } from "@/icons/central";
import { sharedStyles } from "@/theme/shared.styles";
import type { RpcParams } from "../../../../src/shared/rpc-contracts.ts";
import { type AutomationControlSettings, type GookoClient, useClient } from "../client.ts";
import { friendlyDeviceName } from "../deviceName.ts";
import { shortHome } from "../format.ts";
import { useHostPlace } from "../hostPlace.ts";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import { errorText, failureOf } from "../requestError.ts";
import { ControlSetupCard } from "./settings/ControlSetupCard.tsx";
import { controlSteps, missingElsewhere } from "./settings/controlSetup.ts";
import { LoadFailed } from "./settings/LoadFailed.tsx";
import { automationQuery, useAutomationAction, useQueryErrorNotice } from "./settings/queries.ts";
import { SettingsFold } from "./settings/SettingsFold.tsx";
import { SettingsPageHeader, SettingsSectionHeader } from "./settings/SettingsHeader.tsx";
import { CardSkeleton } from "./settings/SettingsSkeletons.tsx";
import { settingsStyles } from "./settings/settings.styles.ts";
import { useHasOtherPeople } from "./settings/useHasOtherPeople.ts";

export function AutomationSettingsView({ client }: { client: GookoClient }) {
  const t = useT();
  const owner = useClient(client, () => client.selfInfo?.user.role !== "member");
  const statusQuery = useQuery({
    ...automationQuery(client),
    // Something is still to be set up on the host: seen as soon as it is done, without a refresh. A download moves on.
    refetchInterval: ({ state: { data } }) => {
      if (!owner || !data || controlSteps(data).length === 0) return false;
      const phase = data.computer.setup?.install?.phase;
      return phase && phase !== "failed" ? 1_000 : 3_000;
    },
  });
  const status = statusQuery.data;
  const loading = statusQuery.isPending && statusQuery.isFetching;
  const [asked, setAsked] = useState(false);
  const refreshing = asked && statusQuery.isFetching;
  const loadError = statusQuery.isError ? errorText(statusQuery.error) : "";
  const save = useAutomationAction((params: RpcParams<"automation.update">) => client.request("automation.update", params));
  const openBrowser = useAutomationAction(() => client.request("browser.openLogin"));
  const closeBrowser = useAutomationAction(() => client.request("browser.stop"));
  const saving = save.isPending;
  const browserBusy = openBrowser.isPending ? "open" : closeBrowser.isPending ? "stop" : null;

  const { isLocal, host, screenSharing } = useHostPlace(client);
  const serverHost = useClient(client, () => client.serverHost);
  const hostInfo = useClient(client, () => client.hostInfo);
  // The switches are the shared setup: the owner's to change, everyone's to see. A person's own browser is theirs.
  const hasOthers = useHasOtherPeople(client);

  // With the last status still on the page, a failed load says so in the app's error banner; without one the page does.
  const hasStatus = Boolean(status);
  const showLoadError = useCallback(
    (error: unknown) => {
      if (hasStatus) client.showError(failureOf(error));
    },
    [client, hasStatus],
  );
  useQueryErrorNotice(statusQuery, showLoadError);

  const load = () => {
    setAsked(true);
    void statusQuery.refetch().finally(() => setAsked(false));
  };
  const showError = (err: unknown) => client.showError(failureOf(err));

  const updateControl = (target: "browserControl" | "computerControl", next: AutomationControlSettings) =>
    save.mutate({ [target]: next }, { onError: showError });

  const hostName = friendlyDeviceName(status?.host?.name || hostInfo?.name || serverHost || "") || host;

  const openLoginBrowser = () =>
    openBrowser.mutate(undefined, {
      onError: showError,
      // Here the window shows up by itself; on another Mac, say where it opened.
      onSuccess: (res) => {
        if (!isLocal) {
          toast.success(t("automation.browserOpenedRemote", { host: res.host?.name || hostName }), {
            duration: 8000,
            ...(screenSharing ? { action: { label: t("automation.screenSharing"), onClick: () => void client.openScreenSharing() } } : {}),
          });
        }
      },
    });

  const stopBrowser = () => closeBrowser.mutate(undefined, { onError: showError });

  const renderScopeRow = (target: "browserControl" | "computerControl", current: AutomationControlSettings) => (
    <CardRow roomy>
      <RowText title={target === "browserControl" ? t("automation.browserTitle") : t("automation.computerTitle")} description={t("mcp.scopeLabel")} />
      <span {...stylex.props(settingsStyles.control)}>
        <ScopeToggle disabled={saving || !owner} scopes={current.scopes} onChange={(scopes) => updateControl(target, { ...current, scopes })} />
      </span>
    </CardRow>
  );

  const browser = status?.browser;
  const computer = status?.computer;
  const cuaPermsReady = Boolean(computer?.installed && computer.accessibility === true && computer.screenRecording === true);
  const steps = status ? controlSteps(status) : [];
  // Not usable yet: the owner has the steps above, anyone else is told whose they are.
  const pending = (part: "browser" | "computer") => {
    const program = status && missingElsewhere(status, part);
    if (program) return t("automation.setup.missingElsewhere", { program, host: hostName });
    if (steps.length === 0) return undefined;
    return owner ? t("automation.setup.afterSetup") : t("automation.setup.ownerSetsUp");
  };

  const openLoginBtn = browser && (
    <Button
      size="sm"
      variant="secondary"
      icon={<Icon icon={IconSquareArrowTopRight} />}
      loading={browserBusy === "open"}
      disabled={!browser.available || browserBusy !== null}
      onClick={() => openLoginBrowser()}
    >
      {isLocal ? t("automation.openLoginLocal") : t("automation.openLoginRemote")}
    </Button>
  );

  const browserScoped = Boolean(browser?.settings.enabled);
  const computerScoped = Boolean(computer?.installed && computer.settings.enabled);

  const computerToggleSubtitle = !cuaPermsReady
    ? computer?.settings.enabled
      ? pending("computer")
      : undefined
    : computer?.version
      ? t("automation.permsReadyVersion", { version: computer.version })
      : t("automation.permsReadySummary");

  return (
    <>
      <SettingsPageHeader
        title={t("settings.automation")}
        description={!owner ? t("settings.ownerManaged") : undefined}
        action={
          <Tooltip content={t("automation.refresh")} side="bottom">
            <IconButton
              icon={<Icon icon={IconArrowRotateClockwise} className={stylex.props(refreshing && settingsStyles.spinIcon).className} />}
              label={t("automation.refresh")}
              title=""
              disabled={refreshing}
              onClick={load}
            />
          </Tooltip>
        }
      />

      {!loading && !status && loadError ? (
        <LoadFailed error={loadError} onRetry={load} />
      ) : (
        <>
          {owner && status && steps.length > 0 && <ControlSetupCard client={client} steps={steps} computer={status.computer} hostName={hostName} />}
          <SettingsSectionHeader
            title={t("automation.browserTitle")}
            description={t(hasOthers ? "automation.browserDesc" : "automation.browserDescSolo")}
            first={!owner || steps.length === 0}
          />
          {loading && !status ? (
            <CardSkeleton rows={2} variant="list" label={t("chat.loading")} />
          ) : (
            browser && (
              <Card as="section" flush xstyle={settingsStyles.card} aria-label={t("automation.browserTitle")}>
                <CardRow roomy>
                  <span {...stylex.props(settingsStyles.rowMain)}>
                    <span {...stylex.props(settingsStyles.logo)} aria-hidden="true">
                      <Icon icon={IconGlobe2} />
                    </span>
                    <RowText
                      title={
                        <>
                          <span>{t("automation.browserToggle")}</span>
                          {browser.lease ? (
                            <StatusText tone="ok">{t("automation.leasedBy", { who: browser.lease.holderTitle ?? browser.lease.holder })}</StatusText>
                          ) : (
                            browser.available &&
                            browser.running && <StatusText tone="ok">{t("automation.browserRunning", { count: browser.tabCount })}</StatusText>
                          )}
                        </>
                      }
                      description={(!browser.available && browser.settings.enabled && pending("browser")) || t("automation.browserToggleHint")}
                    />
                  </span>
                  <span {...stylex.props(settingsStyles.control)}>
                    <Switch
                      checked={browser.settings.enabled}
                      disabled={saving || !owner}
                      onCheckedChange={(next) => updateControl("browserControl", { ...browser.settings, enabled: next })}
                      aria-label={t("automation.browserToggle")}
                    />
                  </span>
                </CardRow>

                {browser.available && (browser.settings.enabled || browser.running) && (
                  <CardRow roomy>
                    <RowText title={t("automation.browserLoginRow")} titleTip={shortHome(browser.profileDir)} description={t("automation.browserLoginHint")} />
                    <span {...stylex.props(settingsStyles.control)}>
                      {browser.running && (
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={<Icon icon={IconStopCircle} />}
                          loading={browserBusy === "stop"}
                          disabled={browserBusy !== null}
                          onClick={() => stopBrowser()}
                        >
                          {t("automation.stopBrowser")}
                        </Button>
                      )}
                      {isLocal ? (
                        openLoginBtn
                      ) : (
                        <Tooltip content={t("automation.openLoginRemoteTip", { host: hostName })} side="top">
                          <span>{openLoginBtn}</span>
                        </Tooltip>
                      )}
                    </span>
                  </CardRow>
                )}
              </Card>
            )
          )}

          <SettingsSectionHeader
            title={t("automation.computerTitle")}
            description={isLocal ? t("automation.computerDesc") : t("automation.computerDescRemote", { host: hostName })}
          />
          {loading && !status ? (
            <CardSkeleton rows={1} variant="list" label={t("chat.loading")} />
          ) : (
            computer && (
              <>
                <Card as="section" flush xstyle={settingsStyles.card} aria-label={t("automation.computerTitle")}>
                  <CardRow roomy>
                    <span {...stylex.props(settingsStyles.rowMain)}>
                      <span {...stylex.props(settingsStyles.logo)} aria-hidden="true">
                        <Icon icon={IconMacbook} />
                      </span>
                      <RowText
                        title={
                          <>
                            <span>{t("automation.computerToggle")}</span>
                            {computer.lease ? (
                              <StatusText tone="ok">{t("automation.leasedBy", { who: computer.lease.holderTitle ?? computer.lease.holder })}</StatusText>
                            ) : null}
                          </>
                        }
                        description={computerToggleSubtitle}
                        descriptionXstyle={sharedStyles.selectable}
                      />
                    </span>
                    <span {...stylex.props(settingsStyles.control)}>
                      <Switch
                        checked={computer.settings.enabled}
                        disabled={saving || !owner}
                        onCheckedChange={(next) => updateControl("computerControl", { ...computer.settings, enabled: next })}
                        aria-label={t("automation.computerToggle")}
                      />
                    </span>
                  </CardRow>

                  {computer.installed &&
                    computer.settings.enabled &&
                    cuaPermsReady &&
                    !computer.error &&
                    computer.healthHints &&
                    computer.healthHints.length > 0 &&
                    computer.healthOverall !== "ok" && (
                      <CardRow roomy>
                        <RowText description={computer.healthHints.join("; ")} descriptionXstyle={sharedStyles.selectable} />
                      </CardRow>
                    )}

                  {computer.error && (
                    <CardRow roomy>
                      <RowText error={computer.error} />
                    </CardRow>
                  )}
                </Card>

                <p {...stylex.props(settingsStyles.noteBox)}>
                  <Icon icon={IconCircleInfo} className={stylex.props(settingsStyles.noteBoxIcon).className} />
                  <span>{t(hasOthers ? "automation.guardrailsSummary" : "automation.guardrailsSummarySolo")}</span>
                </p>
              </>
            )
          )}

          {/* Which conversations may use them: the defaults suit most people. */}
          {(browserScoped || computerScoped) && (
            <SettingsFold title={t("settings.advanced")} desc={t("automation.advancedSub")}>
              <Card as="section" flush xstyle={settingsStyles.card} aria-label={t("settings.advanced")}>
                {browser && browserScoped && renderScopeRow("browserControl", browser.settings)}
                {computer && computerScoped && renderScopeRow("computerControl", computer.settings)}
              </Card>
            </SettingsFold>
          )}
        </>
      )}
    </>
  );
}
