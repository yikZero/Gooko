// A load a page did itself (not a query: App.tsx asks again for those) and that failed is done again with the connection.
import { useEffect, useEffectEvent } from "react";
import { type GookoClient, useClient } from "./client.ts";

export function useRetryOnReconnect(client: GookoClient, failed: boolean, load: () => void): void {
  const connected = useClient(client, () => client.status === "connected");
  const again = useEffectEvent(() => {
    if (failed) load();
  });
  useEffect(() => {
    if (connected) again();
  }, [connected]);
}
