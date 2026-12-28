// How Gooko and the assistants change how they look (docs/multi-user.md D12): `draw_avatar` draws one to show the
// person, `set_assistant_avatar` saves what they chose. Gooko may change its own and its person's assistants'; an
// assistant only its own.
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assistantSlugFromId } from "../assistant.ts";
import { drawAvatar } from "../avatar/draw.ts";
import { designFrom, FAMILY_IDS, isFamilyId } from "../avatar/family.ts";
import { type AvatarOwner, describeAvatar } from "../avatar-spec.ts";
import { resolveAvatarInput, syncAvatarRef } from "../avatar-store.ts";
import { clientError } from "../client-errors.ts";
import { mainOf } from "../people.ts";
import type { AssistantInfo } from "../protocol.ts";
import type { ConversationRow } from "../store.ts";
import { evidenceDir } from "../tools.ts";
import type { GookoDialogContext } from "./dialog.ts";
import { noSuchAssistant } from "./dialog-access.ts";
import { snakeFields } from "./helpers.ts";
import { readIdentity, saveIdentity } from "./identity.ts";

export async function handleAvatarDialog(ctx: GookoDialogContext, row: ConversationRow, method: string, input: Record<string, unknown>): Promise<unknown> {
  if (method === "draw_avatar") return draw(ctx, row, input);
  const text = (key: string) => (typeof input[key] === "string" && (input[key] as string).trim() ? (input[key] as string).trim() : undefined);

  const target = whose(ctx, row, text("id"));
  const owner: AvatarOwner = target ? "assistant" : "main";
  const preset = text("preset");
  const imagePath = text("image_path");
  if ((preset === undefined) === (imagePath === undefined)) throw new Error("Give one of: preset, image_path");
  if (preset === "initials" && owner === "main") throw new Error("Gooko shows a picture, not initials: use preset gooko for its own");
  if (preset && preset !== "gooko" && preset !== "initials" && !isFamilyId(preset)) {
    throw new Error(`preset is gooko, initials or one of: ${FAMILY_IDS.join(", ")}`);
  }
  const raw = imagePath
    ? { kind: "image", path: imagePath }
    : preset === "initials"
      ? null
      : preset === "gooko"
        ? { kind: "preset", id: preset }
        : { kind: "family", id: preset };
  const avatar = await resolveAvatarInput(ctx.home, ctx.store, row.userId, raw, owner);
  if (target) {
    const saved = await ctx.saveAssistant({ id: target.id, name: target.name, avatar, userId: row.userId });
    return { assistant: saved.name, avatar: describeAvatar(saved.avatar, "assistant"), note: "Saved: the apps show it now." };
  }
  const identity = saveIdentity(ctx.home, row.userId, { avatar });
  syncAvatarRef(ctx.home, ctx.store, mainOf(row.userId), identity.avatar);
  ctx.host.listChanged();
  return { assistant: identity.name, avatar: describeAvatar(identity.avatar, "main"), note: "Saved: the apps show it now." };
}

/** The assistant `named` names (undefined: the person's own Gooko); an assistant may only name itself. */
function whose(ctx: GookoDialogContext, row: ConversationRow, named: string | undefined): AssistantInfo | undefined {
  const wanted = named?.replace(/^@/, "").toLowerCase();
  const mainName = readIdentity(ctx.home, row.userId).name.toLowerCase();
  if (row.kind === "main" && (!wanted || wanted === "self" || wanted === mainName)) return undefined;
  const own = ctx.assistants().filter((a) => a.userId === row.userId);
  const self = row.kind === "assistant" ? own.find((a) => a.id === assistantSlugFromId(row.id)) : undefined;
  if (row.kind === "assistant") {
    if (wanted && wanted !== "self" && wanted !== self?.id && wanted !== self?.name.toLowerCase()) {
      throw clientError("An assistant may only change its own avatar", "助手只能换自己的头像");
    }
    if (!self) throw new Error("This assistant is gone");
    return self;
  }
  // "main" or "gooko" is the person's Gooko unless an assistant has that name.
  const found = own.find((a) => a.id === wanted || a.name.toLowerCase() === wanted);
  if (!found && (wanted === "main" || wanted === "gooko")) return undefined;
  if (!found) throw noSuchAssistant(named ?? "", own);
  return found;
}

/** Draws into the conversation's own folder of files; the answer has the design, for the assistant to go on from. */
function draw(ctx: GookoDialogContext, row: ConversationRow, input: Record<string, unknown>): unknown {
  const design = designFrom(input);
  const png = drawAvatar(design);
  const dir = evidenceDir(ctx.home, row.id);
  mkdirSync(dir, { recursive: true });
  const imagePath = join(dir, `avatar-${randomBytes(3).toString("hex")}.png`);
  writeFileSync(imagePath, png);
  return { imagePath, mimeType: "image/png", design: snakeFields(design) };
}
