// Dragging a file out of the window, to the Finder or another app, which get the file itself and not an address. With
// the server on another machine it is fetched first: the drag begins once it is here, if the button is still held.
import type { DragEvent } from "react";
import type { GookoClient } from "../client.ts";
import { t } from "../i18n.ts";
import { type FileSource, liveFilePath } from "./fileSource.ts";
import { rememberDrag } from "./ownDrag.ts";
import { transfer, tried } from "./transfers.ts";

async function dragOut(client: GookoClient, source: FileSource, drag: NonNullable<GookoClient["files"]["drag"]>): Promise<void> {
  const letGo = new AbortController();
  rememberDrag();
  const given = () =>
    transfer(client, source, "media.fetching", (target) => {
      window.addEventListener("pointerup", () => client.files.stop(target.job), { capture: true, signal: letGo.signal });
      return drag({ ...target, path: liveFilePath(source) });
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
      // Without it the browser goes on from the press and selects the words the pointer passes.
      document.getSelection()?.removeAllRanges();
      void dragOut(client, source, drag);
    },
  };
}
