// What was written on a notification and not sent goes in its conversation's input box. Another device may have written
// there meanwhile, so it goes behind the draft the server has now, never behind one from before the connection was lost.
// The main process keeps each reply until this says where it is (electron/notification-replies.ts).
import type { DesktopBridge } from "../electron/ipc-contract.ts";
import type { GookoClient } from "./client.ts";
import type { DraftStore } from "./drafts.ts";

export function createReplyPlacing(deps: {
  readonly client: Pick<GookoClient, "status" | "onChange">;
  readonly drafts: Pick<DraftStore, "putBack" | "subscribe">;
  readonly bridge: Pick<DesktopBridge, "unsentReplies" | "repliesPlaced" | "onUnsentReplies"> | undefined;
  /** A reply does not fit under the draft: it goes in once there is room. Said once for each. */
  readonly onNoRoom: () => void;
}) {
  const { client, drafts, bridge } = deps;
  /** The server's drafts came with the connection being made or up now. They come just before it is said to be up. */
  let came = false;
  /** The drafts here are what the server has over this connection. */
  let current = false;
  let status = client.status;
  let placing = false;
  let again = false;
  const noRoom = new Set<string>();

  async function place(): Promise<void> {
    if (!current) return;
    again = true;
    if (placing) return;
    placing = true;
    try {
      while (again) {
        again = false;
        const unsent = (await bridge?.unsentReplies?.()) ?? [];
        // The connection may be gone by now, and with it the draft this would go behind.
        if (!current) return;
        const placed = unsent.filter((reply) => drafts.putBack(reply.conversationId, [reply]).length > 0).map(({ key }) => key);
        if (placed.length > 0) bridge?.repliesPlaced?.(placed);
        const left = unsent.filter(({ key }) => !placed.includes(key));
        if (left.some(({ key }) => !noRoom.has(key))) deps.onNoRoom();
        noRoom.clear();
        for (const { key } of left) noRoom.add(key);
      }
    } finally {
      placing = false;
    }
  }

  const stops = [
    bridge?.onUnsentReplies?.(() => void place()),
    client.onChange(() => {
      if (client.status === status) return;
      status = client.status;
      current = came && status === "connected";
      if (current) void place();
      else came = false;
    }),
    drafts.subscribe(() => {
      if (noRoom.size > 0) void place();
    }),
  ];
  return {
    /** After the server's drafts are in `drafts`. */
    draftsCame(): void {
      came = true;
      current = client.status === "connected";
      void place();
    },
    stop(): void {
      current = false;
      for (const stop of stops) stop?.();
    },
  };
}
