// A session's changes (`sessions.diff.get`), kept per session, workspace and scope by TanStack Query: one opened again
// shows its last answer while it is read again. useReadAfter.ts says when; Query reads by itself only what it has no
// answer for, and (App.tsx) what failed while the connection was gone.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import type { ConversationInfo, GookoClient, SessionDiffResponse } from "../../client.ts";
import { useReadAfter } from "./useReadAfter.ts";

export type DiffScope = "working" | "branch";

export interface SessionDiffOptions {
  readonly conversationId: string;
  readonly workspace?: string;
  readonly scope: DiffScope;
  readonly setup: ConversationInfo["setup"];
  readonly refreshTick: number;
  readonly loading: boolean;
  readonly asking: boolean;
}

export interface SessionDiff {
  readonly diff?: SessionDiffResponse;
  /** Why the last read failed; none while it is read again. */
  readonly error: string;
  /** The file picked, from the click on; else the one the server picked. */
  readonly selectedFile?: string;
  pickFile(path: string): void;
  /** All of it again. */
  reload(): void;
}

export function useSessionDiff(
  client: GookoClient,
  { conversationId, workspace, scope, setup, refreshTick, loading, asking }: SessionDiffOptions,
): SessionDiff {
  const queryClient = useQueryClient();
  const queryKey = ["session-diff", conversationId, workspace ?? "", scope];
  const facts = `${scope} ${refreshTick}`;
  /** What was clicked in each scope, until an answer after the first `answers` says which file it is about. */
  const [picked, setPicked] = useState<Partial<Record<DiffScope, { readonly file: string; readonly answers: number }>>>({});
  /** A click, for the read it starts: that one may be for the file alone. */
  const clickRef = useRef<{ readonly file: string; readonly fileOnly: boolean }>(undefined);
  /** What the last read of each scope began with. */
  const begunRef = useRef<Partial<Record<DiffScope, { readonly facts: string; readonly fileOnly: boolean }>>>({});

  const query = useQuery({
    queryKey,
    queryFn: (): Promise<SessionDiffResponse> => {
      const { file, fileOnly } = clickRef.current ?? { file: selectedFile, fileOnly: false };
      clickRef.current = undefined;
      begunRef.current[scope] = { facts, fileOnly };
      return client.request("sessions.diff.get", {
        id: conversationId,
        ...(workspace ? { workspace } : {}),
        scope,
        ...(file ? { file } : {}),
        ...(fileOnly ? { fileOnly: true } : {}),
      });
    },
    // Query reads what it has nothing of: not before the first answer about the session, which may move the scope.
    enabled: ({ state }) => setup === "ready" && (!loading || state.data !== undefined),
    // What it has is read again only when asked to (below). After a failure Query would do it by itself: not while the
    // session is asked about.
    staleTime: asking ? "static" : Number.POSITIVE_INFINITY,
    refetchOnMount: false,
  });
  const { data: diff, refetch } = query;
  const answers = queryClient.getQueryState(queryKey)?.dataUpdateCount ?? 0;
  const pick = picked[scope];
  const selectedFile = pick && pick.answers === answers ? pick.file : diff?.selectedFile;

  /** `join`: a read of everything that began with the same facts will do. */
  const reload = async (join: boolean) => {
    const begun = begunRef.current[scope];
    const same = begun?.facts === facts && !begun.fileOnly;
    // Without an answer yet, refetch() joins the read on its way, which may have begun before what changed since.
    if (!diff && !same) await queryClient.cancelQueries({ queryKey, exact: true });
    await refetch({ cancelRefetch: !(join && same) });
  };
  const pickFile = (file: string) => {
    setPicked((prev) => ({ ...prev, [scope]: { file, answers } }));
    // The click takes the place of a read on its way: if that was of everything, so is this, or the list stays old.
    const readingAll = queryClient.isFetching({ queryKey, exact: true }) > 0 && !begunRef.current[scope]?.fileOnly;
    clickRef.current = { file, fileOnly: !readingAll };
    void refetch();
  };

  // Whenever the tab is seen (React <Activity> suspends effects while it is hidden), and after each answer about the session.
  useReadAfter(setup === "ready" ? facts : undefined, { asking, shown: diff !== undefined, loading }, () => void reload(true));

  // An error from before it was opened says nothing about now.
  const error = query.isFetching || !query.isFetchedAfterMount ? "" : (query.error?.message ?? "");
  return { diff, error, selectedFile, pickFile, reload: () => void reload(false) };
}
