// The page in place of the workspace while this app and the server are of two versions (src/protocolCompat.ts): which one
// to update, with only that one's update. The workspace comes back by itself once the server says hello in this version.

import * as stylex from "@stylexjs/stylex";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useState } from "react";
import { TextButton } from "@/components/ui/TextButton";
import { type GookoClient, useClient } from "../client.ts";
import { checkForDesktopUpdate, useDesktopUpdate } from "../desktopUpdate.ts";
import { useHostPlace } from "../hostPlace.ts";
import { useT } from "../i18n.ts";
import { OnboardingHead, OnboardingShell } from "./onboarding/OnboardingShell.tsx";
import { AppUpdateRows } from "./settings/AppUpdateRows.tsx";
import { DisconnectDialog } from "./settings/DisconnectDialog.tsx";
import { ServerUpdateRow, useServerUpdate } from "./settings/ServerUpdateRow.tsx";
import { settingsStyles } from "./settings/settings.styles.ts";

export function VersionGate({ client, connected, children }: { client: GookoClient; connected: boolean; children: ReactNode }) {
  const compat = useClient(client, () => client.compat);
  if (compat === "ok") return children;
  return <OtherVersion client={client} connected={connected} appOlder={compat === "appOlder"} />;
}

function OtherVersion({ client, connected, appOlder }: { client: GookoClient; connected: boolean; appOlder: boolean }) {
  const t = useT();
  const [disconnecting, setDisconnecting] = useState(false);
  return (
    <OnboardingShell offline={!connected}>
      {appOlder ? <AppOlder /> : <ServerOlder client={client} connected={connected} />}
      <div>
        <TextButton size="md" onClick={() => setDisconnecting(true)}>
          {t("devices.disconnectTitle")}
        </TextButton>
      </div>
      <DisconnectDialog client={client} connected={connected} open={disconnecting} onOpenChange={setDisconnecting} />
    </OnboardingShell>
  );
}

function AppOlder() {
  const t = useT();
  const update = useDesktopUpdate();
  useEffect(() => void checkForDesktopUpdate(true), []);
  return (
    <>
      <OnboardingHead title={t("compat.appOlder")} subtitle={t("compat.appOlderDesc")} />
      {update && (
        <section {...stylex.props(settingsStyles.card)} aria-label={t("update.sectionTitle")}>
          <AppUpdateRows update={update} notes={false} />
        </section>
      )}
    </>
  );
}

function ServerOlder({ client, connected }: { client: GookoClient; connected: boolean }) {
  const t = useT();
  const { isLocal, host } = useHostPlace(client);
  const admin = useClient(client, () => client.selfInfo?.user?.role === "owner");
  // The app brings the server it installed here along by itself, soon after it starts.
  const local = useQuery({
    queryKey: ["local-server-updating"],
    queryFn: async () => (await client.localStatus())?.updating === true,
    enabled: isLocal,
    refetchInterval: 2_000,
  });
  const update = useServerUpdate(client, admin && connected);
  if (local.data) return <OnboardingHead title={t("compat.serverUpdating")} subtitle={t("compat.serverUpdatingDesc")} />;
  // Not answered: a server from before this could be asked by an app of another version.
  const fromHere = update.state !== undefined || update.shown;
  const what = !admin ? t("compat.serverOlderMemberDesc") : fromHere ? t("compat.serverOlderOwnerDesc") : t("compat.serverOlderHostDesc", { host });
  return (
    <>
      <OnboardingHead title={t("compat.serverOlder")} subtitle={what} />
      {admin && fromHere && (
        <section {...stylex.props(settingsStyles.card)} aria-label={t("update.sectionTitle")}>
          <ServerUpdateRow client={client} update={update} divided={false} />
        </section>
      )}
    </>
  );
}
