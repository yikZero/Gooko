// Steer messages sent but not yet delivered to the model, shown at the tail of the conversation right away as the
// messages they will be (their pictures and files too). Its person can take back one that is in the agent's queue; one on
// its way there (`waitingIds`) says something only when it waits for the conversation's memory to be organized.
import type { ReactNode } from "react";
import type { GookoClient, QueuedMessage } from "../../client.ts";
import { type ProjectedUserEntry, sendingEntry } from "./sendingEcho.ts";
import { StandaloneTriggerLine } from "./systemTriggers.tsx";

/** What `UserItem` draws of each, the same object as long as the message is: a waiting bubble does not render with every token. */
const entries = new WeakMap<QueuedMessage, ProjectedUserEntry>();
function entryOf(item: QueuedMessage): ProjectedUserEntry {
  const entry = entries.get(item) ?? sendingEntry({ ...item, key: item.id });
  entries.set(item, entry);
  return entry;
}

/** Called, not mounted: `render` counts the gaps from one row to the next, in the order of the page. */
export function pendingSteerBubbles({
  client,
  items,
  waitingIds,
  heldNote,
  render,
}: {
  readonly client: GookoClient;
  readonly items: readonly QueuedMessage[];
  readonly waitingIds?: ReadonlySet<string>;
  /** Said under one on its way while the conversation compacts. */
  readonly heldNote: string | undefined;
  /** Draws a message the model has not read: its id, the entry it will be, and the line under it or what can be taken back. */
  readonly render: (itemId: string, entry: ProjectedUserEntry, waits: { note?: string } | { queued: QueuedMessage }) => ReactNode;
}): ReactNode[] {
  return items.map((item) =>
    item.trigger ? (
      <StandaloneTriggerLine key={`steer-${item.id}`} trigger={item.trigger} details={item.details} client={client} itemId={`steer-${item.id}`} />
    ) : (
      render(`steer-${item.id}`, entryOf(item), waitingIds?.has(item.id) ? { note: heldNote } : { queued: item })
    ),
  );
}
