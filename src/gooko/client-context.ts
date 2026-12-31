// What a conversation's bridge is told at the start of a turn (`client_context`): the host, the device the person
// writes from, their other devices online, the language they are answered in, and whether they read the reply on a phone.

import { hostDisplayName } from "../hostname.ts";
import { collectHostLanAddresses } from "../pairing.ts";
import { replyLanguageOf } from "../reply-language.ts";
import { resolveAssistantSender } from "../sender-tag.ts";
import type { ConversationRow } from "../store.ts";
import type { GookoDialogContext } from "./dialog.ts";

export function clientContext(ctx: Pick<GookoDialogContext, "home" | "store" | "host" | "onlineDevices">, row: ConversationRow) {
  const sender = ctx.host.lastClient(row.id);
  const own = new Set(ctx.store.listDevices(row.userId).map((d) => d.id));
  const online = ctx.onlineDevices().filter((d) => own.has(d.deviceId));
  const replyLanguage = replyLanguageOf(ctx.home, ctx.store, row.userId);
  const delegatedFollowUp =
    (row.kind === "main" || row.kind === "assistant") && row.followUp && row.ownerConversation !== row.id
      ? resolveAssistantSender(ctx.home, ctx.store, row.ownerConversation).name
      : undefined;
  // An assistant's message carries the device its person wrote to that assistant from, but the reply goes to the assistant.
  const onPhone = sender && (sender.platform === "ios" || sender.platform === "android");
  const readsOnPhone = ctx.store.lastWrittenBy(row.id) === "owner" ? onPhone : false;
  return {
    host: {
      name: hostDisplayName(),
      platform: process.platform,
      lanAddresses: collectHostLanAddresses(),
    },
    ...(sender ? { sender: { deviceId: sender.deviceId, deviceName: sender.deviceName, isLocal: sender.isLocal, platform: sender.platform } } : {}),
    onlineDevices: online.map((d) => ({ deviceId: d.deviceId, deviceName: d.deviceName, isLocal: d.isLocal, platform: d.platform })),
    ...(replyLanguage ? { replyLanguage } : {}),
    ...(readsOnPhone === undefined ? {} : { readsOnPhone }),
    ...(delegatedFollowUp ? { delegatedFollowUp } : {}),
  };
}
