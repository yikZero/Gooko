// The settings snapshot most sections read (a TanStack query) and the queue their saves go through, one at a time.
// Usage and devices ask again on every visit; the others whenever Settings opens or they come back into view.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type RefObject, useCallback, useEffect, useMemo } from "react";
import { toast } from "@/components/ui/Toaster";
import type { DeviceInfo, SettingsChange, SettingsSnapshot } from "../../../../../src/shared/rpc-results.ts";
import type { GookoClient } from "../../client.ts";
import { errorText } from "../../requestError.ts";
import type { SettingsSection } from "../Sidebar.tsx";
import { ONBOARDING_KEY } from "../setup/useOnboarding.ts";
import { settingsKeys, snapshotQuery } from "./queries.ts";
import { needsSettingsSnapshot } from "./settingsRules.ts";

export interface SettingsSnapshotController {
  snapshot?: SettingsSnapshot;
  /** The latest snapshot, for saves queued behind others. */
  snapshotRef: RefObject<SettingsSnapshot | undefined>;
  loading: boolean;
  /** Why the first snapshot could not be loaded. */
  error: string;
  retry: () => void;
  applySnapshot: (data: SettingsSnapshot) => void;
  updateDevices: (devices: readonly DeviceInfo[], fallback?: SettingsSnapshot) => void;
  enqueuePatch: (task: () => Promise<boolean>) => Promise<boolean>;
  patchServer: (patch: SettingsChange, note?: string, refreshModels?: boolean) => Promise<boolean>;
  showToast: (text: string) => void;
  /** Sign-ins changed: the app's model lists ask the server again. */
  modelsChanged: () => void;
}

export function useSettingsSnapshot(client: GookoClient, section: SettingsSection, onSaved: () => void): SettingsSnapshotController {
  const needsSnapshot = needsSettingsSnapshot(section);

  const queryClient = useQueryClient();
  const query = useQuery({ ...snapshotQuery(client), enabled: needsSnapshot });
  const snapshot = query.data;
  const { refetch } = query;

  const snapshotRef = useMemo<RefObject<SettingsSnapshot | undefined>>(
    () => ({
      get current() {
        return queryClient.getQueryData<SettingsSnapshot>(settingsKeys.snapshot);
      },
    }),
    [queryClient],
  );

  const showToast = useCallback((text: string) => {
    toast.success(text);
  }, []);

  // A saved answer is newer than any request still on its way: drop that one, keep this.
  const applySnapshot = useCallback(
    (data: SettingsSnapshot) => {
      queryClient.setQueryData(settingsKeys.snapshot, data);
      void queryClient.cancelQueries({ queryKey: settingsKeys.snapshot });
    },
    [queryClient],
  );

  const updateDevices = useCallback(
    (devices: readonly DeviceInfo[], fallback?: SettingsSnapshot) => {
      queryClient.setQueryData<SettingsSnapshot>(settingsKeys.snapshot, (prev) => (prev ? { ...prev, devices } : fallback));
      void queryClient.cancelQueries({ queryKey: settingsKeys.snapshot });
    },
    [queryClient],
  );

  // Usage and devices change by themselves: ask again on each visit (joining a request already on its way).
  useEffect(() => {
    if (section === "usage" || section === "devices") void refetch({ cancelRefetch: false });
  }, [section, refetch]);

  const patchServer = useCallback(
    async (patch: SettingsChange, note?: string, refreshModels = false) => {
      try {
        const next = await client.request("settings.update", patch);
        applySnapshot(next);
        // The getting-started guide counts what they said about themselves.
        if ("userContext" in patch) void queryClient.invalidateQueries({ queryKey: ONBOARDING_KEY });
        if (refreshModels) onSaved();
        if (note) showToast(note);
        return true;
      } catch (reason) {
        toast.error(errorText(reason));
        return false;
      }
    },
    [client, applySnapshot, onSaved, showToast, queryClient],
  );

  // One save at a time, in the order asked: each reads the snapshot the one before it left.
  const { mutateAsync: runPatch } = useMutation({
    mutationFn: (task: () => Promise<boolean>) => task(),
    scope: { id: "settings-save" },
  });
  const enqueuePatch = useCallback((task: () => Promise<boolean>) => runPatch(task).catch(() => false), [runPatch]);

  const retry = useCallback(() => {
    void refetch();
  }, [refetch]);

  return {
    snapshot,
    snapshotRef,
    // Only the first answer shows a skeleton; later ones replace the page in place.
    loading: needsSnapshot && !snapshot && query.isFetching,
    error: query.isError && !snapshot ? errorText(query.error) : "",
    retry,
    applySnapshot,
    updateDevices,
    enqueuePatch,
    patchServer,
    showToast,
    modelsChanged: onSaved,
  };
}
