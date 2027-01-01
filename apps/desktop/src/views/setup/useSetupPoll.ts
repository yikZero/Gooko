import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useId } from "react";
import type { SetupStatus } from "../../../../../src/setup/types.ts";
import type { GookoClient } from "../../client.ts";

/**
 * Asks how setup is getting on every `every` ms while `on`, also while the window is hidden (the person is in an
 * installer or a browser then), and tells each answer. One that failed is asked again like the rest.
 */
export function useSetupPoll(client: GookoClient, on: boolean, every: number, onAnswer: (next: SetupStatus) => void): void {
  const queryClient = useQueryClient();
  // Of its own: the step before is still there as the next one is drawn.
  const id = useId();
  const { data, dataUpdatedAt } = useQuery({
    queryKey: ["setup-poll", id],
    queryFn: () => client.request("setup.get"),
    enabled: on,
    refetchInterval: every,
    refetchIntervalInBackground: true,
    gcTime: 0,
  });
  const tell = useEffectEvent(() => {
    if (on && data) onAnswer(data);
  });
  // Each answer, also one that says the same: what is shown may have moved on meanwhile.
  // biome-ignore lint/correctness/useExhaustiveDependencies: when it came
  useEffect(() => tell(), [dataUpdatedAt]);
  // An answer on its way when this stops is from before what comes next: started again, it would be taken for its first.
  useEffect(() => {
    if (!on) return;
    return () => queryClient.removeQueries({ queryKey: ["setup-poll", id] });
  }, [on, id, queryClient]);
}
