// The words and the mark of a task wherever one shows: a row on the task page or in the sidebar, the pill in its
// conversation's header. One place, so they say the same thing.

import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "@/components/ui/Toaster";
import type { TaskInfo } from "../../../../../src/protocol.ts";
import type { RpcParams } from "../../../../../src/shared/rpc-contracts.ts";
import type { AssistantInfo, GookoClient } from "../../client.ts";
import { useGookoIdentity } from "../../components/GookoIdentity.tsx";
import { language, useT } from "../../i18n.ts";
import { formatMessageTime } from "../../time.ts";
import { formatMinutes } from "../../turnFolding.ts";
import { getRelativeClockTick, subscribeRelativeClock } from "../../visibility.ts";
import { finishBlocked } from "./taskFinish.ts";
import { markWord, rowParts, rowText, wordText } from "./taskReasons.ts";

export type DismissReason = "irrelevant" | "handled" | "later";

/** What a task says about itself, in the interface language. `listName`: the assistant whose list it is on. */
export function useTaskText(listName: (list: string) => string) {
  const t = useT();
  useSyncExternalStore(subscribeRelativeClock, getRelativeClockTick); // how long a task has waited moves on by itself
  const opts = { when: (at: number) => formatMessageTime(at), sinceText: (at: number) => formatMinutes(Date.now() - at, language()), listName };
  /** Where it stands, in a few words (the pill in its conversation's header). */
  const label = (task: TaskInfo): string => wordText(task, task.word, t, opts);
  /** The one muted line of its row: the question, the to-do, the reply, why it is set aside. */
  const rowLine = (task: TaskInfo): string => rowText(task, t, opts);
  /** The same for a row, which has a place for each. */
  const parts = (task: TaskInfo) => rowParts(task, t, opts);
  /** That line without the words of `label`, for a place that shows them itself. */
  const detail = (task: TaskInfo): string => rowText({ list: task.list, row: { ...task.row, word: undefined } }, t, opts);
  /** What its mark says, in words. */
  const markLabel = (task: TaskInfo): string | undefined => {
    const word = markWord(task);
    return word && wordText(task, word, t, opts);
  };
  /** The same line, led by what its mark says where a row has only the mark. */
  const markedLine = (task: TaskInfo): string => rowText(task, t, opts, markWord(task));
  return { label, rowLine, parts, detail, markLabel, markedLine };
}

/** Resolves a task/suggestion list id to its assistant name, the person's Gooko, or "Removed assistant". */
export function useTaskListName(assistants: readonly AssistantInfo[], homeId: string): (list: string) => string {
  const t = useT();
  const own = useGookoIdentity();
  return useCallback(
    (list: string) => assistants.find((a) => a.conversationId === list)?.name ?? (list === homeId || !list ? own.name : t("tasks.goneAssistant")),
    [assistants, homeId, own.name, t],
  );
}

/** Starting and turning down what waits to be started, each once at a time; a refusal shows as a toast. */
export function useSuggestionActions(client: GookoClient, onOpenConversation?: (id: string) => void) {
  const t = useT();
  const [busyIds, setBusyIds] = useState<readonly string[]>([]);
  const inFlight = useRef<Set<string>>(new Set());

  const run = useCallback(async <T>(id: string, ask: () => Promise<T>): Promise<T | undefined> => {
    if (inFlight.current.has(id)) return undefined;
    inFlight.current.add(id);
    setBusyIds((prev) => [...prev, id]);
    try {
      return await ask();
    } catch (reason: unknown) {
      toast.error(reason instanceof Error ? reason.message : String(reason));
      return undefined;
    } finally {
      inFlight.current.delete(id);
      setBusyIds((prev) => prev.filter((item) => item !== id));
    }
  }, []);

  /** It becomes a task and starts; the person stays where they are, with the way to it. */
  const start = useCallback(
    async (id: string): Promise<boolean> => {
      const answer = await run(id, () => client.request("suggestions.accept", { id }));
      if (!answer) return false;
      toast(
        t("tasks.started"),
        onOpenConversation ? { action: { label: t("nav.open"), onClick: () => onOpenConversation(answer.conversationId) } } : undefined,
      );
      return true;
    },
    [client, run, t, onOpenConversation],
  );
  /** `reason`: for a suggestion; what the person asked to note is only taken off. */
  const dismiss = useCallback(
    (id: string, reason?: DismissReason) => void run(id, () => client.request("suggestions.dismiss", { id, ...(reason ? { reason } : {}) })),
    [client, run],
  );
  const isBusy = useCallback((id: string) => busyIds.includes(id), [busyIds]);

  return { start, dismiss, isBusy };
}

/** What a person does to a task from the sidebar, a row or its conversation; a refusal shows as a toast (there is no place beside it). */
export function useTaskActions(client: GookoClient) {
  const t = useT();
  return useMemo(() => {
    const said = (reason: unknown) => {
      toast.error(reason instanceof Error ? reason.message : String(reason));
      return false;
    };
    const ask = <M extends "tasks.complete" | "tasks.reopen" | "tasks.park" | "tasks.unpark">(method: M, params: RpcParams<M>) =>
      client.request(method, params).then(() => true, said);
    return {
      /** Off the open list; its conversation stays, and it can be brought back for the next few seconds. */
      done: async ({ id }: { readonly id: string }) => {
        if (finishBlocked(client, { id })) return said(new Error(t("tasks.stopFirst")));
        if (!(await ask("tasks.complete", { id }))) return false;
        toast(t("tasks.doneToast"), { action: { label: t("queue.undo"), onClick: () => void ask("tasks.reopen", { id }) } });
        return true;
      },
      reopen: ({ id }: { readonly id: string }) => ask("tasks.reopen", { id }),
      /** Set aside until a time; `note` says why. */
      park: async ({ id }: { readonly id: string }, until: number, note?: string) => {
        if (!(await ask("tasks.park", { id, until, ...(note ? { note } : {}) }))) return false;
        toast(t("tasks.parkedToast"), { action: { label: t("queue.undo"), onClick: () => void ask("tasks.unpark", { id }) } });
        return true;
      },
      unpark: ({ id }: { readonly id: string }) => ask("tasks.unpark", { id }),
    };
  }, [client, t]);
}
