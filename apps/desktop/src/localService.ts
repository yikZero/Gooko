// Whether this computer's own server is off because its person turned it off (Settings → Computer & devices): then the
// window says so and offers to turn it on, instead of "Can't connect, retrying".
import { useQuery } from "@tanstack/react-query";
import { type GookoClient, useClient } from "./client.ts";

export function useLocalPaused(client: GookoClient): boolean {
  // Only while there is no connection: a server that answers is not paused.
  const away = useClient(client, () => client.isLocal && client.status !== "connected");
  const local = useQuery({
    queryKey: ["local-server"],
    queryFn: async () => (await client.localStatus()) ?? null,
    enabled: away,
    refetchInterval: 3_000,
  });
  return away && local.data?.paused === true;
}
