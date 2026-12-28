// Dragging a file out of the window, to the Finder or another app, which get the file itself and not an address. With
// the server on another machine it is fetched first: the drag begins once it is here, if the button is still held.
import type { DragEvent } from "react";
import type { GookoClient } from "../client.ts";
import { t } from "../i18n.ts";
import type { FileSource } from "./fileSource.ts";
import { transfer, tried } from "./transfers.ts";

let dragged = false;

/** Whether what is dragged over the window is a file that came out of it: the chat does not offer to attach it. */
export const ownFileDragged = (): boolean => dragged;

/** Remembers it until the button is up again. No event says so: while the system drags, the window hears of no pointer. */
function rememberDrag(): void {
  if (dragged) return;
  dragged = true;
  const over = new AbortController();
  const forget = (event: PointerEvent) => {
    if (event.type === "pointermove" && event.buttons > 0) return;
    dragged = false;
    over.abort();
  };
  for (const type of ["pointermove", "pointerdown"] as const) window.addEventListener(type, forget, { capture: true, signal: over.signal });
}

async function dragOut(client: GookoClient, source: FileSource, drag: NonNullable<GookoClient["files"]["drag"]>): Promise<void> {
  const letGo = new AbortController();
  rememberDrag();
  const given = () =>
    transfer(client, source, "media.fetching", (target) => {
      window.addEventListener("pointerup", () => client.files.stop(target.job), { capture: true, signal: letGo.signal });
      return drag({ ...target, path: source.path });
    });
  await tried(async () => (await given()) !== false, t("media.dragFailed"));
  letGo.abort();
}

/** Props for the element that stands for the file; none for a folder, or without the desktop app around the page. */
export function fileDragProps(client: GookoClient, source: FileSource, isDir = false) {
  const { drag } = client.files;
  if (isDir || !drag) return {};
  return {
    draggable: true,
    onDragStart: (event: DragEvent) => {
      // The page's own drag would carry an address.
      event.preventDefault();
      void dragOut(client, source, drag);
    },
  };
}
