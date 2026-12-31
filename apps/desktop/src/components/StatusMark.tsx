// The mark of a session in a mixed list, and the assistants' avatars.

import * as stylex from "@stylexjs/stylex";
import { Avatar, type AvatarSize } from "@/components/ui/Avatar";
import { IconConsole } from "@/icons/central";
import { colors } from "@/theme/tokens.stylex";
import type { TaskInfo } from "../../../../src/protocol.ts";
import type { AvatarSpec } from "../client.ts";
import { Icon } from "../icon.tsx";
import { isGookoId } from "../navigation.ts";
import { RowMarkSlot } from "../views/tasks/TaskRow.tsx";
import { avatarSrc, useGookoIdentity } from "./GookoIdentity.tsx";

/** A session in a mixed list (search): the mark its task has in the sidebar, in the place of its icon. */
export function SessionGlyph({ task, label }: { task?: TaskInfo; label?: string }) {
  return task?.mark ? <RowMarkSlot mark={task.mark} label={label} /> : <Icon icon={IconConsole} className={stylex.props(styles.icon).className} />;
}

const styles = stylex.create({ icon: { color: colors.muted } });

const DEFAULT_AVATAR_SIZE: AvatarSize = 32;

/** Avatar for Gooko: the Peep Lime mascot by default, in the Avatar frame. */
export function AssistantAvatar({ src, size = DEFAULT_AVATAR_SIZE }: { src?: string; size?: AvatarSize }) {
  const own = useGookoIdentity();
  return <Avatar name={own.name} seed="gooko" shape="square" size={size} src={src ?? own.src} aria-hidden="true" />;
}

/** The picture an assistant shows as (Gooko's own, or the avatar chosen for it); none means a monogram. */
export function assistantAvatarSrc({ conversationId, avatar }: { conversationId?: string; avatar?: AvatarSpec }): string | undefined {
  return avatarSrc(avatar, isGookoId(conversationId) ? "main" : "assistant");
}

/** Avatar for specialist assistants: the one chosen for it, else its monogram. */
export function SpecialistAvatar({ id, name, avatar, size = DEFAULT_AVATAR_SIZE }: { id: string; name: string; avatar?: AvatarSpec; size?: AvatarSize }) {
  const src = assistantAvatarSrc({ avatar });
  return <Avatar name={name} seed={id} shape="square" size={size} src={src} aria-hidden="true" />;
}
