// The person's own Gooko as they shaped it (name and avatar, docs/multi-user.md D12), for everything that draws it,
// and how any avatar (AvatarSpec) shows as an image.
import { createContext, useContext } from "react";
import type { AvatarSpec } from "../../../../src/protocol.ts";
// The new shaded Gooko logo everywhere, matching GookoFace and the app icon.
import gookoAvatarUrl from "../assets/gooko-avatar.svg";
import { fileResolver } from "../files/resolver.ts";

export interface GookoIdentityValue {
  readonly name: string;
  /** An image URL: the person's own avatar, or the default Gooko. */
  readonly src: string;
}

export const DEFAULT_GOOKO: GookoIdentityValue = { name: "Gooko", src: gookoAvatarUrl };

export const GookoIdentityContext = createContext<GookoIdentityValue>(DEFAULT_GOOKO);

export const useGookoIdentity = () => useContext(GookoIdentityContext);

/**
 * The image an avatar shows: none for the initials. Left out, a person's own Gooko (`main`) shows Gooko's picture
 * and an assistant its initials.
 */
export function avatarSrc(spec: AvatarSpec | undefined, owner: "main" | "assistant"): string | undefined {
  if (spec?.kind === "image") return fileResolver.fileUrl(spec.fileId);
  return owner === "main" ? gookoAvatarUrl : undefined;
}

/** The identity from the person's own Gooko conversation (its title is the name). */
export function gookoIdentityOf(main: { readonly title: string; readonly avatar?: AvatarSpec } | undefined): GookoIdentityValue {
  if (!main) return DEFAULT_GOOKO;
  return { name: main.title || DEFAULT_GOOKO.name, src: avatarSrc(main.avatar, "main") ?? gookoAvatarUrl };
}
