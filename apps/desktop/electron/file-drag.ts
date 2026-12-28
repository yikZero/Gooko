// The picture under the pointer while a file is dragged out of the window (`gooko:dragFile`, os-bridge.ts).
import { setTimeout as sleep } from "node:timers/promises";
import type { App, NativeImage, nativeImage } from "electron";

/** In points: the long side of a picture of the file. */
const SIDE = 64;
/** The drag waits for its picture, and the person with it: a file Quick Look is slow with gets its kind's icon. */
const PATIENCE_MS = 250;

/** A small picture of the file as the Finder shows it, else the icon of its kind. */
export async function fileDragIcon(
  file: string,
  app: Pick<App, "getFileIcon">,
  images: Pick<typeof nativeImage, "createThumbnailFromPath" | "createFromBuffer">,
): Promise<NativeImage> {
  const picture = process.platform === "darwin" ? await Promise.race([thumbnail(file, images), sleep(PATIENCE_MS, undefined)]) : undefined;
  return picture ?? (await app.getFileIcon(file, { size: "normal" }));
}

async function thumbnail(file: string, images: Pick<typeof nativeImage, "createThumbnailFromPath" | "createFromBuffer">): Promise<NativeImage | undefined> {
  const drawn = await images.createThumbnailFromPath(file, { width: SIDE, height: SIDE }).catch(() => undefined);
  if (!drawn || drawn.isEmpty()) return undefined;
  // Electron gives any picture the square that was asked for, and it would be dragged squeezed. Its pixels have the true shape.
  const png = drawn.toPNG();
  const { width, height } = images.createFromBuffer(png).getSize();
  const picture = images.createFromBuffer(png, { scaleFactor: Math.max(1, Math.round(Math.max(width, height) / SIDE)) });
  return picture.isEmpty() ? undefined : picture;
}
