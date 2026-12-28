// Settings → Computer & devices → Host: the host Mac itself (identity, live connection status, network access for other
// devices, remote screen sharing, sleep prevention, and HTTP proxy). Host-wide settings are the owner's to change,
// everyone's to see.
import * as stylex from "@stylexjs/stylex";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { StatusText } from "@/components/StatusText";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, CardRow, RowText } from "@/components/ui/Card";
import { cardLine } from "@/components/ui/card.styles";
import { AlertDialog } from "@/components/ui/Dialog";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Loading, Skeleton } from "@/components/ui/Skeleton";
import { Switch } from "@/components/ui/Switch";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconImac, IconSquareArrowTopRight } from "@/icons/central";
import type { RpcParams } from "../../../../../src/shared/rpc-contracts.ts";
import { type ConnectionStatus, type GookoClient, type KeepAwakeMode, useClient } from "../../client.ts";
import { friendlyDeviceName } from "../../deviceName.ts";
import { connectionStatusKey, connectionTone } from "../../format.ts";
import { useHostPlace } from "../../hostPlace.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { useLocalPaused } from "../../localService.ts";
import { failureOf } from "../../requestError.ts";
import { ProxySettingRow } from "./ProxySettingRow.tsx";
import { automationQuery, useAutomationAction } from "./queries.ts";
import { SettingsSectionHeader } from "./SettingsHeader.tsx";
import { settingsStyles } from "./settings.styles.ts";
import { listenOnNetworkRow } from "./settingsRules.ts";
import type { SettingsSnapshotController } from "./useSettingsSnapshot.ts";

export function HostSection({ client, status, controller }: { client: GookoClient; status: ConnectionStatus; controller: SettingsSnapshotController }) {
  const t = useT();
  const { snapshot, loading: settingsLoading, applySnapshot, enqueuePatch, patchServer, showToast } = controller;
  const connected = status === "connected";
  const automationQueryState = useQuery({ ...automationQuery(client), enabled: connected });
  const automation = automationQueryState.data;
  const hostLoading = connected && automationQueryState.isPending && automationQueryState.isFetching;
  const save = useAutomationAction((params: RpcParams<"automation.update">) => client.request("automation.update", params));
  const saving = save.isPending;

  const { isLocal, host, screenSharing } = useHostPlace(client);
  const paused = useLocalPaused(client);
  const serverHost = useClient(client, () => client.serverHost);
  const hostInfo = useClient(client, () => client.hostInfo);
  const owner = useClient(client, () => client.selfInfo?.user.role !== "member");

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const listen = listenOnNetworkRow(owner, snapshot);
  const [listenPicked, setListenPicked] = useState<boolean>();
  const [listenOffOpen, setListenOffOpen] = useState(false);
  const saveListen = async (next: boolean) => {
    setListenPicked(next);
    try {
      await enqueuePatch(() => patchServer({ listenOnNetwork: next }));
    } finally {
      if (mountedRef.current) setListenPicked(undefined);
    }
  };

  const hostName = friendlyDeviceName(automation?.host?.name || hostInfo?.name || serverHost || "") || host;
  const hostMeta = isLocal
    ? t("automation.hostLocalHint")
    : serverHost && serverHost !== hostName
      ? `${t("automation.hostRemoteShort")} · ${serverHost}`
      : t("automation.hostRemoteShort");

  const keepAwake = automation?.host?.keepAwake;
  const updateKeepAwake = (mode: KeepAwakeMode) => save.mutate({ keepAwake: mode }, { onError: (err) => client.showError(failureOf(err)) });
  const keepAwakeLive = keepAwake?.mode === "running" && keepAwake.active;
  const pendingListenAndProxy = !snapshot && settingsLoading;
  const pendingKeepAwake = !keepAwake && hostLoading;
  const showPendingRows = pendingListenAndProxy || pendingKeepAwake;

  const title = isLocal ? t("automation.hostSection") : t("automation.hostSectionRemote");

  return (
    <>
      <SettingsSectionHeader title={title} description={!owner ? t("settings.ownerManaged") : undefined} first />
      <Card as="section" flush xstyle={settingsStyles.card} aria-label={title}>
        <CardRow roomy>
          <span {...stylex.props(settingsStyles.rowMain)}>
            <span {...stylex.props(settingsStyles.logo)} aria-hidden="true">
              <Icon icon={IconImac} />
            </span>
            <RowText
              title={
                <>
                  {hostName}
                  {connected ? (
                    <StatusText tone="ok">{t(connectionStatusKey(status))}</StatusText>
                  ) : (
                    <Badge size="md" dot tone={connectionTone(status)}>
                      {t(connectionStatusKey(status, paused))}
                    </Badge>
                  )}
                </>
              }
              description={hostMeta}
            />
          </span>
          {screenSharing && (
            <span {...stylex.props(settingsStyles.control)}>
              <Tooltip content={t("automation.screenSharingHint", { host })} side="top">
                <Button size="sm" variant="secondary" icon={<Icon icon={IconSquareArrowTopRight} />} onClick={() => void client.openScreenSharing()}>
                  {t("automation.screenSharing")}
                </Button>
              </Tooltip>
            </span>
          )}
        </CardRow>

        {listen && (
          <CardRow roomy>
            <RowText
              title={t("devices.listenTitle")}
              description={
                listen.fromEnv
                  ? t("devices.listenFromEnv")
                  : isLocal
                    ? t(owner ? "devices.listenHint" : "devices.listenHintMember")
                    : t("devices.listenHintRemote", { host })
              }
            />
            <span {...stylex.props(settingsStyles.control)}>
              <Switch
                aria-label={t("devices.listenTitle")}
                checked={listenPicked ?? listen.checked}
                disabled={!connected || listen.disabled || listenPicked !== undefined}
                // From another computer this may end its own connection, with no way back from here.
                onCheckedChange={(next) => (next || isLocal ? void saveListen(next) : setListenOffOpen(true))}
              />
            </span>
          </CardRow>
        )}

        {/* A server that cannot be kept awake (no Mac) is one that does not go to sleep: nothing to choose. */}
        {keepAwake?.supported && (
          <CardRow roomy>
            <RowText
              title={
                <>
                  {t("automation.keepAwakeTitle")}
                  {keepAwakeLive && <StatusText tone="ok">{t("automation.keepAwakeActiveNow")}</StatusText>}
                </>
              }
              description={t("automation.keepAwakeHint")}
            />
            <span {...stylex.props(settingsStyles.control)}>
              <SegmentedControl<KeepAwakeMode>
                variant="tray"
                size="sm"
                aria-label={t("automation.keepAwakeTitle")}
                disabled={!connected || saving || !owner}
                value={keepAwake.mode}
                onChange={(mode) => {
                  if (connected && owner && !saving) updateKeepAwake(mode);
                }}
                options={[
                  { value: "off", label: t("automation.keepAwakeOff") },
                  { value: "running", label: t("automation.keepAwakeRunning") },
                  { value: "always", label: t("automation.keepAwakeAlways") },
                ]}
              />
            </span>
          </CardRow>
        )}

        {snapshot && (
          <ProxySettingRow
            client={client}
            owner={owner}
            disabled={!connected}
            snapshot={snapshot}
            applySnapshot={applySnapshot}
            enqueuePatch={enqueuePatch}
            showToast={showToast}
          />
        )}

        {showPendingRows && (
          <Loading label={t("chat.loading")} xstyle={[cardLine.row, cardLine.roomy]}>
            {pendingListenAndProxy && (
              <CardRow roomy>
                <RowText>
                  <Skeleton width={144} height={12} line={20} />
                  <Skeleton width={248} height={10} line={16} />
                </RowText>
                <Skeleton width={32} height={18} radius={9} />
              </CardRow>
            )}
            {pendingKeepAwake && (
              <CardRow roomy>
                <RowText>
                  <Skeleton width={108} height={12} line={20} />
                  <Skeleton width={236} height={10} line={16} />
                </RowText>
                <Skeleton width={168} height={24} radius={6} />
              </CardRow>
            )}
            {pendingListenAndProxy && (
              <CardRow roomy>
                <RowText>
                  <Skeleton width={96} height={12} line={20} />
                  <Skeleton width={212} height={10} line={16} />
                </RowText>
                <Skeleton width={160} height={24} radius={6} />
              </CardRow>
            )}
          </Loading>
        )}
      </Card>
      <AlertDialog
        open={listenOffOpen}
        onOpenChange={setListenOffOpen}
        title={t("devices.listenOffTitle")}
        description={t("devices.listenOffRemote", { host })}
        cancelLabel={t("common.cancel")}
        confirmLabel={t("devices.listenOffConfirm")}
        danger
        onConfirm={() => {
          setListenOffOpen(false);
          void saveListen(false);
        }}
      />
    </>
  );
}
