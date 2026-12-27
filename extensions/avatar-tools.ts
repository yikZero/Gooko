// How Gooko and the assistants change how they look (docs/multi-user.md D12): draw an avatar of Gooko's family, or take
// a ready one or a picture, and save it only after the person has seen it and said yes.
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { FAMILY_IDS } from "../src/avatar/family.ts";
import { THIS_MACHINE } from "../src/shared/machine.ts";
import type { HostCall, JsonWrap, MediaWrap } from "./host.ts";

/** `isMain`: the person's own Gooko, which may also change its person's assistants' avatars. */
export function createAvatarTools(host: HostCall, json: JsonWrap, media: MediaWrap, isMain: boolean) {
  const whose = isMain
    ? "yours or one of your person's assistants' (target: its id or name; leave it out for yours)"
    : "yours (an assistant changes only its own)";
  const drawAvatar = defineTool({
    name: "draw_avatar",
    label: "Draw avatar",
    description: [
      "Draw an avatar in the family look of Gooko's: one plain creature close to the camera on a dark square, head tilted, big shiny eyes. Light, shade, eyes and background are added for you; you choose only what makes it this one. You get the picture back, and its design to change and draw again. Nothing is saved: show your person the picture, then set_assistant_avatar with its path.",
      "Keep it as plain as Gooko, who is only a green outline with two nostrils. It is seen at 40 px in a list beside others:",
      "- One idea says who it is: the outline, or one thing on the head; for an animal known by its face, a patch and a beak or nose instead. No patterns, sparkles, text, props or second accessory.",
      "- One soft, slightly muted body color, light enough for the dark eyes; other parts near it or pale. Nothing neon.",
      "- Start from the `like` nearest to the idea and change what differs. A new `body` or part only when no member has the shape: few points, round corners, nothing thin.",
      "Coordinates (body and parts): SVG paths with M L C Q Z, absolute, in the head's own square, which is then tilted and enlarged; what shows is about x 80 to 940, y 0 to 850. The eyes are ovals 270 wide and 300 high around 350,416 and 674,416, the mouth at 512,640; faceY moves these, not the parts.",
      "Look at the result before you show it: eyes free, parts attached and not cut off, readable when small. Draw again until it is.",
    ].join("\n"),
    parameters: Type.Object({
      like: Type.Optional(Type.String({ description: `Whose design to start from: plain (a bare round head; default), ${FAMILY_IDS.join(", ")}` })),
      color: Type.Optional(Type.String({ description: "The body, #RRGGBB" })),
      body: Type.Optional(
        Type.String({
          description:
            "The outline, wide and running out of the picture at the bottom: start at M-200 1360, end at 1224 1360 Z. The head's top is near y 190, and it is about 1000 wide at y 830",
        }),
      ),
      parts: Type.Optional(
        Type.Array(
          Type.Object({
            path: Type.String({
              description: "Both ears can be one path. What stands on the head is between y 0 and 200, its foot well inside the body",
            }),
            color: Type.Optional(Type.String({ description: "#RRGGBB; the body's when left out" })),
            place: Type.Optional(
              Type.Union([Type.Literal("behind"), Type.Literal("inside"), Type.Literal("over")], {
                description: "behind the body (ears, a leaf; default), inside its outline (a face patch), over it (a cap, a beak); always under the eyes",
              }),
            ),
          }),
          { maxItems: 3, description: "Replaces the parts of `like`; [] for none" },
        ),
      ),
      eyes: Type.Optional(
        Type.Union([Type.Literal("two"), Type.Literal("one"), Type.Literal("sleepy")], { description: "Default two; one is a single big eye" }),
      ),
      mouth: Type.Optional(
        Type.Union([Type.Literal("smile"), Type.Literal("nose"), Type.Literal("none")], {
          description: "Default smile; nose: two nostrils; none under a beak",
        }),
      ),
      tilt: Type.Optional(Type.Number({ description: "The head's tilt in degrees, -25 to 25 (default 14)" })),
      faceY: Type.Optional(Type.Number({ description: "Moves eyes and mouth down (or up, below 0), -100 to 150; 80 to 150 under a cap" })),
    }),
    async execute(_id, params) {
      return media(await host("draw_avatar", params));
    },
  });
  const setAvatar = defineTool({
    name: "set_assistant_avatar",
    label: "Set avatar",
    description: `Change an avatar: ${whose}. First show your person the picture in your reply and save it only after they say yes. Give exactly one of: preset or image_path. For one of their own, draw it with draw_avatar.`,
    parameters: Type.Object({
      ...(isMain ? { target: Type.Optional(Type.String({ description: "The assistant's id or name; leave out for your own avatar" })) } : {}),
      preset: Type.Optional(
        Type.String({
          description: `'gooko' (Gooko's own picture; only Gooko's), 'initials' (an assistant's name initials), or a ready one: ${FAMILY_IDS.join(", ")}`,
        }),
      ),
      image_path: Type.Optional(
        Type.String({ description: `A PNG, JPEG, HEIC or WebP picture on ${THIS_MACHINE} (not SVG); cut to its middle square, at most 512 px` }),
      ),
    }),
    async execute(_id, params) {
      return json(await host("set_assistant_avatar", params));
    },
  });

  return [drawAvatar, setAvatar];
}
