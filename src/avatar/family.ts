// The avatars to choose from: Gooko's family. Each is told apart by its outline and its color, with at most one thing on
// its head, so that none shouts in a list. The frog's outline is Gooko's alone.
import { setImmediate } from "node:timers/promises";
import { blobId } from "../files/blobs.ts";
import { AVATAR_MAX_PX } from "../files/types.ts";
import type { AvatarOption } from "../protocol.ts";
import { hueOfPixels } from "../shared/assistant-color.ts";
import { type AvatarDesign, avatarPixels, drawAvatar, encodePng } from "./draw.ts";

const DOME = "M-200 1360 C-90 1160 -20 1010 24 830 C24 420 200 186 512 186 C824 186 1000 420 1000 830 C1044 1010 1114 1160 1224 1360 Z";
const DROP =
  "M-200 1360 C-90 1160 -20 1030 24 860 C20 600 140 400 330 268 C420 206 470 130 440 40 C432 10 460 -8 488 8 C600 72 652 150 712 262 C894 390 1004 600 1000 860 C1044 1030 1114 1160 1224 1360 Z";
const CAT =
  "M-200 1360 C-90 1160 -20 1010 24 830 C20 660 60 520 128 412 C112 300 116 190 146 96 C156 62 190 58 216 82 C286 142 344 190 392 222 C470 200 554 200 632 222 C680 190 738 142 808 82 C834 58 868 62 878 96 C908 190 912 300 896 412 C964 520 1004 660 1000 830 C1044 1010 1114 1160 1224 1360 Z";
const CLOUD =
  "M-260 1360 C-190 1230 -130 1120 -60 1010 C-130 850 -70 690 70 630 C20 440 150 280 330 290 C390 150 620 130 710 270 C880 240 1020 400 970 590 C1120 660 1160 850 1080 1000 C1150 1120 1220 1240 1290 1360 Z";

export const FAMILY = {
  sprout: {
    body: DOME,
    color: "#8FDFA9",
    parts: [
      {
        path: "M494 240 C500 200 500 180 494 156 C410 166 330 122 306 40 C302 24 312 14 328 18 C420 30 486 74 512 136 C538 70 604 22 696 12 C714 10 722 22 718 36 C692 114 616 162 530 156 C534 180 534 200 534 240 Z",
        color: "#A3DE5C",
      },
    ],
  },
  drop: { body: DROP, color: "#7CC4F5", eyes: "sleepy", tilt: -12, faceY: 40 },
  antenna: {
    body: DOME,
    color: "#F2A5C3",
    faceY: 20,
    parts: [
      {
        path: "M344 270 C342 214 330 178 312 148 C272 154 240 126 240 88 C240 50 270 22 306 22 C344 22 372 52 372 88 C372 104 368 118 358 130 C378 166 388 208 390 260 Z M680 270 C682 214 694 178 712 148 C752 154 784 126 784 88 C784 50 754 22 718 22 C680 22 652 52 652 88 C652 104 656 118 666 130 C646 166 636 208 634 260 Z",
      },
    ],
  },
  horns: {
    body: DOME,
    color: "#A995F2",
    eyes: "one",
    parts: [
      {
        path: "M200 400 C150 310 140 190 176 92 C186 66 212 66 226 88 C272 162 340 212 424 240 L400 360 Z M824 400 C874 310 884 190 848 92 C838 66 812 66 798 88 C752 162 684 212 600 240 L624 360 Z",
        color: "#E6DDFB",
      },
    ],
  },
  cat: { body: CAT, color: "#F0B078", mouth: "nose", tilt: -10 },
  bear: {
    body: DOME,
    color: "#C49C7E",
    mouth: "nose",
    parts: [
      {
        path: "M240 130 C340 130 420 210 420 310 C420 420 340 490 240 490 C140 490 60 410 60 310 C60 210 140 130 240 130 Z M784 130 C884 130 964 210 964 310 C964 410 884 490 784 490 C684 490 604 420 604 310 C604 210 684 130 784 130 Z",
      },
    ],
  },
  bunny: {
    body: DOME,
    color: "#EDE6DC",
    tilt: 10,
    faceY: 50,
    parts: [
      {
        path: "M300 360 C240 250 220 110 262 20 C284 -26 338 -26 362 20 C404 110 426 220 430 340 Z M724 360 C784 250 804 110 762 20 C740 -26 686 -26 662 20 C620 110 598 220 594 340 Z",
      },
    ],
  },
  cloud: { body: CLOUD, color: "#B4C4DA", tilt: -8, faceY: 60 },
} satisfies Record<string, AvatarDesign>;

export type FamilyId = keyof typeof FAMILY;
export const FAMILY_IDS = Object.keys(FAMILY) as readonly FamilyId[];
export const isFamilyId = (value: unknown): value is FamilyId => typeof value === "string" && Object.hasOwn(FAMILY, value);

export interface FamilyPicture {
  readonly png: Buffer;
  /** Small, for the choices in the app. */
  readonly thumbnail: Buffer;
  readonly hue: number | undefined;
}

const pictures = new Map<FamilyId, FamilyPicture>();
const THUMBNAIL_PX = 132;

/** Drawn once per run of the server: about a tenth of a second each. */
export function familyPicture(id: FamilyId): FamilyPicture {
  const known = pictures.get(id);
  if (known) return known;
  const pixels = avatarPixels(FAMILY[id]);
  const made = {
    png: encodePng(pixels, AVATAR_MAX_PX),
    thumbnail: drawAvatar(FAMILY[id], THUMBNAIL_PX),
    hue: hueOfPixels(pixels, AVATAR_MAX_PX, AVATAR_MAX_PX),
  };
  pictures.set(id, made);
  return made;
}

/** The choices as the app shows them. Others are served between two drawings. */
export async function familyChoices(): Promise<AvatarOption[]> {
  const options: AvatarOption[] = [];
  for (const id of FAMILY_IDS) {
    const { png, thumbnail, hue } = familyPicture(id);
    options.push({ id, fileId: blobId(png), picture: `data:image/png;base64,${thumbnail.toString("base64")}`, ...(hue === undefined ? {} : { hue }) });
    await setImmediate();
  }
  return options;
}

/**
 * What an assistant asks to have drawn: a member of the family to start from, and what is different. Checked here; the
 * messages are for the assistant.
 */
export function designFrom(raw: Readonly<Record<string, unknown>>): AvatarDesign {
  const like = raw.like ?? "plain";
  if (like !== "plain" && !isFamilyId(like)) throw new Error(`like is plain or one of: ${FAMILY_IDS.join(", ")}`);
  const start: AvatarDesign = like === "plain" ? { body: DOME, color: "#9FB4C8" } : FAMILY[like];
  const color = (value: unknown): string => {
    if (typeof value !== "string" || !/^#[0-9a-f]{6}$/i.test(value)) throw new Error("A color is written #RRGGBB");
    return value;
  };
  const path = (value: unknown): string => {
    if (typeof value !== "string" || !value.trim() || value.length > MAX_PATH) throw new Error(`A path is at most ${MAX_PATH} characters`);
    return value;
  };
  const oneOf = <T extends string>(name: string, value: unknown, allowed: readonly T[]): T => {
    if (!allowed.includes(value as T)) throw new Error(`${name} is one of: ${allowed.join(", ")}`);
    return value as T;
  };
  const number = (name: string, value: unknown, low: number, high: number): number => {
    if (typeof value !== "number" || !(value >= low && value <= high)) throw new Error(`${name} is a number from ${low} to ${high}`);
    return value;
  };
  if (raw.parts !== undefined && (!Array.isArray(raw.parts) || raw.parts.length > MAX_PARTS)) throw new Error(`parts is a list of at most ${MAX_PARTS}`);
  return {
    ...start,
    ...(raw.color === undefined ? {} : { color: color(raw.color) }),
    ...(raw.body === undefined ? {} : { body: path(raw.body) }),
    ...(raw.parts === undefined
      ? {}
      : {
          parts: (raw.parts as readonly Record<string, unknown>[]).map((part) => ({
            path: path(part?.path),
            ...(part.color === undefined ? {} : { color: color(part.color) }),
            ...(part.place === undefined ? {} : { place: oneOf("place", part.place, ["behind", "inside", "over"] as const) }),
          })),
        }),
    ...(raw.eyes === undefined ? {} : { eyes: oneOf("eyes", raw.eyes, ["two", "one", "sleepy"] as const) }),
    ...(raw.mouth === undefined ? {} : { mouth: oneOf("mouth", raw.mouth, ["smile", "nose", "none"] as const) }),
    ...(raw.tilt === undefined ? {} : { tilt: number("tilt", raw.tilt, -25, 25) }),
    ...(raw.faceY === undefined ? {} : { faceY: number("faceY", raw.faceY, -100, 150) }),
  };
}

const MAX_PATH = 1500;
const MAX_PARTS = 3;
