import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { usePicture } from "../apps/desktop/src/components/usePicture.ts";
import { createElement, reactRoot, settle } from "./react-root.ts";

const { Activity, useLayoutEffect } = createRequire(new URL("../apps/desktop/package.json", import.meta.url))("react");

const file = new File(["x"], "me.png");
const drawn: string[] = [];

function Picture() {
  const { bitmap } = usePicture(file);
  useLayoutEffect(() => {
    if (bitmap) drawn.push(bitmap.width ? "open" : "closed");
  });
  return bitmap ? "picture" : "reading";
}

test("a picture being cut is there to draw when its page was left and comes back", async () => {
  globalThis.createImageBitmap = (async () => {
    const bitmap = {
      width: 4,
      close() {
        bitmap.width = 0;
      },
    };
    return bitmap;
  }) as unknown as typeof createImageBitmap;
  const root = reactRoot();
  try {
    for (const mode of ["visible", "hidden", "visible"]) {
      root.draw(createElement(Activity, { mode, children: createElement(Picture) }));
      await settle();
    }
    // Drawing one that is closed throws, and takes the window with it.
    assert.ok(drawn.length > 1 && !drawn.includes("closed"), drawn.join());
  } finally {
    root.unmount();
  }
});
