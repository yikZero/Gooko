// What a notification, a link or the Dock asked for, when the app has to hear from its server first: the lists of the
// last connection come before the server's, and what is missing in them may be there all the same.
import { useEffect, useEffectEvent, useState } from "react";
import type { ProjectInfo } from "../../../src/protocol.ts";
import { INBOX_ID } from "../../../src/shared/conversation-ids.ts";
import { projectNamed } from "../../../src/shared/gooko-uri.ts";
import { type GookoClient, useClient } from "./client.ts";

/** Opens the conversation asked for (`pendingSelect`) as soon as a list has it, else once the server says it is there. */
export function usePendingSelect(client: GookoClient, { open, gone }: { readonly open: (conversation: string) => void; readonly gone: () => void }): void {
  const id = useClient(client, () => client.pendingSelect);
  const listed = useClient(client, () => client.pendingSelect === INBOX_ID || client.conversations.some((c) => c.id === client.pendingSelect));
  const connected = useClient(client, () => client.status === "connected");
  const onOpen = useEffectEvent((conversation: string) => {
    open(conversation);
    client.consumeSelect();
  });
  const onGone = useEffectEvent(() => {
    client.consumeSelect();
    gone();
  });
  useEffect(() => {
    if (!id) return;
    if (listed) return onOpen(id);
    // One that is not in the list was finished a while ago, or a link names what is not there or not this person's.
    if (!connected) return;
    let over = false;
    void client.hasConversation(id).then((there) => {
      if (over) return;
      if (there) onOpen(id);
      else onGone();
    });
    return () => {
      over = true;
    };
  }, [client, id, listed, connected]);
}

/** Finds the project a link names, by id or title; it is missing only when the server's own list lacks it. Returns how to ask. */
export function useNamedProject(
  client: GookoClient,
  { found, missing }: { readonly found: (project: ProjectInfo) => void; readonly missing: () => void },
): (name: string | undefined) => void {
  const [name, setName] = useState<string>();
  const project = useClient(client, () => (name ? projectNamed(client.projects, name) : undefined));
  const known = useClient(client, () => client.hostInfo !== undefined);
  const onFound = useEffectEvent(found);
  const onMissing = useEffectEvent(missing);
  useEffect(() => {
    if (!name || !(project || known)) return;
    setName(undefined);
    if (project) onFound(project);
    else onMissing();
  }, [name, project, known]);
  return setName;
}
