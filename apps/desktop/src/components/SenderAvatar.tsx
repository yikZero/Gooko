// The avatar of whoever sent a message from another conversation: the person's own Gooko, or an assistant as it
// looks now (found by its conversation).
import type { QueuedSender } from "../client.ts";
import { useMentions } from "./MentionChip.tsx";
import { AssistantAvatar, SpecialistAvatar } from "./StatusMark.tsx";

export function SenderAvatar({ sender, size }: { sender: QueuedSender; size: number }) {
  const { targets } = useMentions();
  if (sender.id === "main") return <AssistantAvatar size={size} />;
  const avatar = targets.find((target) => target.conversationId === sender.conversationId)?.avatar;
  return <SpecialistAvatar id={sender.id} name={sender.name} avatar={avatar} size={size} />;
}
