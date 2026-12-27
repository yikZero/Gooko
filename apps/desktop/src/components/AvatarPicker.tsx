// Choosing how a person's Gooko or one of their assistants looks (AvatarSpec, docs/multi-user.md D12): the default, one
// of Gooko's family, or a picture of their own, cut square first.

import * as stylex from "@stylexjs/stylex";
import { useQuery } from "@tanstack/react-query";
import { type DragEvent, useRef, useState } from "react";
import { Avatar } from "@/components/ui/Avatar";
import { Skeleton } from "@/components/ui/Skeleton";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconPlusMedium } from "@/icons/central";
import { colors, fontSize, lineHeight, motion } from "@/theme/tokens.stylex";
import type { AvatarChoice, AvatarOption, AvatarSpec } from "../../../../src/protocol.ts";
import type { GookoClient } from "../client.ts";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import { AvatarCropper } from "./AvatarCropper.tsx";
import { avatarSrc } from "./GookoIdentity.tsx";

/** What the picker holds: an avatar, one of the family, a cut picture not uploaded yet, or undefined for the default. */
export type AvatarDraft =
  AvatarSpec | ({ readonly kind: "family" } & AvatarOption) | { readonly kind: "upload"; readonly file: File; readonly url: string } | undefined;

type Owner = "main" | "assistant";

/** A choice's side; the ring of the one picked goes around it, a gap away. */
const TILE = 44;
const RING = 4;

const keyOf = (draft: AvatarDraft): string => {
  if (!draft || draft.kind === "monogram" || draft.kind === "preset") return "default";
  // One of the family is kept as a picture: the same one before it is saved and after.
  return draft.kind === "upload" ? `upload:${draft.url}` : `image:${draft.fileId}`;
};

export const sameAvatar = (a: AvatarDraft, b: AvatarDraft): boolean => keyOf(a) === keyOf(b);

/** The picture a draft shows; none for the initials. */
export const draftSrc = (draft: AvatarDraft, owner: Owner): string | undefined =>
  draft?.kind === "upload" ? draft.url : draft?.kind === "family" ? draft.picture : avatarSrc(draft, owner);

/** As many as the server has (src/avatar/family.ts), so the choices keep their place while they load. */
const FAMILY_SIZE = 5;

/**
 * The draft as `assistants.save` and `assistants.profile.save` take it: null for the default, a cut picture uploaded first into
 * `conversation`'s uploads (the server keeps it as the avatar and removes the upload).
 */
export async function avatarForSave(client: GookoClient, conversation: string, draft: AvatarDraft): Promise<AvatarChoice | null> {
  if (!draft) return null;
  if (draft.kind === "family") return { kind: "family", id: draft.id };
  if (draft.kind !== "upload") return draft;
  const uploaded = await client.uploadFile(conversation, draft.file, { purpose: "avatar" });
  return { kind: "image", fileId: uploaded.id };
}

export function AvatarPicker({
  client,
  owner,
  name,
  seed,
  current,
  value,
  onChange,
}: {
  client: GookoClient;
  owner: Owner;
  /** For the initials (an assistant's default). */
  name: string;
  seed: string;
  /** What it shows now, offered as a choice while another is picked. */
  current: AvatarSpec | undefined;
  value: AvatarDraft;
  onChange: (next: AvatarDraft) => void;
}) {
  const t = useT();
  const inputRef = useRef<HTMLInputElement>(null);
  const [cropping, setCropping] = useState<File | null>(null);
  const [upload, setUpload] = useState<Extract<AvatarDraft, { kind: "upload" }> | null>(null);

  const family = useQuery({
    queryKey: ["avatars"],
    queryFn: async () => (await client.request("assistants.avatars.list")).avatars,
    staleTime: Number.POSITIVE_INFINITY,
  });

  const pick = (file: File | undefined) => {
    if (file?.type.startsWith("image/") && file.type !== "image/svg+xml") setCropping(file);
  };
  const onDrop = (e: DragEvent<HTMLElement>) => {
    const file = e.dataTransfer.files[0];
    if (!file) return;
    e.preventDefault();
    pick(file);
  };

  const choices: { readonly key: string; readonly draft: AvatarDraft; readonly label: string }[] = [
    { key: "default", draft: undefined, label: owner === "main" ? "Gooko" : t("avatar.initials") },
    ...(family.data ?? []).map((option, i) => ({ key: option.id, draft: { kind: "family", ...option } as const, label: t("avatar.option", { n: i + 1 }) })),
  ];
  if (current && !family.isPending && !choices.some((c) => sameAvatar(c.draft, current))) {
    choices.push({ key: "current", draft: current, label: t("avatar.current") });
  }
  if (upload) choices.push({ key: "upload", draft: upload, label: t("avatar.yours") });

  if (cropping) {
    return (
      <AvatarCropper
        file={cropping}
        onCancel={() => setCropping(null)}
        onDone={(file) => {
          const next = { kind: "upload", file, url: URL.createObjectURL(file) } as const;
          // Only once another takes its place: a panel that is hidden for a while still shows it when it is back.
          if (upload) URL.revokeObjectURL(upload.url);
          setUpload(next);
          setCropping(null);
          onChange(next);
        }}
      />
    );
  }

  return (
    // A picture dropped anywhere on it goes to the cropper, as one chosen with the upload tile.
    <fieldset
      aria-label={t("avatar.label")}
      {...stylex.props(styles.root)}
      onDragOver={(e) => e.dataTransfer.types.includes("Files") && e.preventDefault()}
      onDrop={onDrop}
    >
      <p {...stylex.props(styles.label)}>{t("avatar.label")}</p>
      <div {...stylex.props(styles.grid)}>
        {choices.map((choice) => {
          const picked = sameAvatar(value, choice.draft);
          return (
            <Tooltip key={choice.key} content={choice.label}>
              <button
                type="button"
                aria-label={choice.label}
                aria-pressed={picked}
                {...stylex.props(styles.tile, picked && styles.tilePicked)}
                onClick={() => onChange(choice.draft)}
              >
                <Avatar name={name || "A"} seed={seed} shape="square" size={TILE} src={draftSrc(choice.draft, owner)} aria-hidden="true" />
              </button>
            </Tooltip>
          );
        })}
        {family.isPending && Array.from({ length: FAMILY_SIZE }, (_, i) => <Skeleton key={i} width={TILE} height={TILE} radius={TILE / 4} />)}
        <Tooltip content={t("avatar.upload")}>
          <button type="button" aria-label={t("avatar.upload")} {...stylex.props(styles.tile, styles.add)} onClick={() => inputRef.current?.click()}>
            <Icon icon={IconPlusMedium} size={20} />
          </button>
        </Tooltip>
      </div>
      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        hidden
        onChange={(e) => {
          pick(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
    </fieldset>
  );
}

const styles = stylex.create({
  root: { minWidth: 0, margin: 0, padding: 0, borderWidth: 0 },
  label: { margin: 0, marginBottom: 8, fontSize: fontSize.body, lineHeight: lineHeight.body, fontWeight: 500, color: colors.ink },
  grid: { display: "grid", gridTemplateColumns: `repeat(auto-fill, ${TILE}px)`, gap: 12 },
  tile: {
    position: "relative",
    display: "grid",
    placeItems: "center",
    padding: 0,
    borderWidth: 0,
    // The avatar's own corners (a quarter of its side).
    borderRadius: TILE / 4,
    backgroundColor: "transparent",
    width: TILE,
    height: TILE,
  },
  tilePicked: {
    outlineOffset: RING + 1,
    "::after": {
      content: '""',
      position: "absolute",
      inset: -RING,
      borderWidth: 2,
      borderStyle: "solid",
      borderColor: colors.ink,
      borderRadius: TILE / 4 + RING,
      pointerEvents: "none",
    },
  },
  add: {
    borderStyle: "dashed",
    borderWidth: 1,
    borderColor: { default: colors.lineStrong, ":hover": colors.muted },
    color: { default: colors.muted, ":hover": colors.ink },
    transitionProperty: "border-color, color",
    transitionDuration: motion.fast,
  },
});
