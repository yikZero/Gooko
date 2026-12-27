// At the foot of the sidebar while this computer's server is turned off: what stands still, and the button that turns
// it on again.
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Card, CardFooter, CardHeader } from "@/components/ui/Card";
import { type GookoClient, useClient } from "../client.ts";
import { useT } from "../i18n.ts";
import { useLocalPaused } from "../localService.ts";
import { failureOf } from "../requestError.ts";

export function LocalPausedCard({ client }: { client: GookoClient }) {
  const t = useT();
  const paused = useLocalPaused(client);
  const { busy, resume } = useResume(client);
  // It stays while the server starts: launchd says "on" a while before it answers.
  if (!paused && !busy) return null;
  return (
    <Card as="section" xstyle={styles.card}>
      <CardHeader titleAs="p" title={t("devices.pausedTitle")} description={t("devices.pausedDesc")} />
      <CardFooter>
        <Button size="sm" variant="secondary" loading={busy} onClick={() => void resume()}>
          {t("devices.resumeAction")}
        </Button>
      </CardFooter>
    </Card>
  );
}

/** Turns the server on; `busy` until the window is connected to it again, or it failed. */
export function useResume(client: GookoClient): { readonly busy: boolean; readonly resume: () => Promise<void> } {
  const connected = useClient(client, () => client.status === "connected");
  const [asked, setAsked] = useState(false);
  if (asked && connected) setAsked(false);
  const resume = async () => {
    setAsked(true);
    try {
      await client.localPause(false);
    } catch (reason) {
      client.showError(failureOf(reason));
      setAsked(false);
    }
  };
  return { busy: asked, resume };
}

const styles = stylex.create({
  card: { paddingBlock: 12, paddingInline: 12, gap: 8, marginBottom: 6 },
});
