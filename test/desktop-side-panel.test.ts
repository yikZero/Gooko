import assert from "node:assert/strict";
import test from "node:test";
import { useSidePanel } from "../apps/desktop/src/views/conversation/useSidePanel.ts";
import { createElement, reactRoot, settle } from "./react-root.ts";

let side: ReturnType<typeof useSidePanel>;

function Page() {
  side = useSidePanel(true, (choice) => choice ?? false);
  return side.panel ?? "none";
}

test("a search is over once the panel is closed, by either button, and not when the details take its place", async () => {
  const root = reactRoot();
  const press = async (button: "search" | "details") => {
    if (button === "details") side.showDetails(!side.detailsShown());
    else if (side.historyOpen) side.closeHistory();
    else side.openHistory();
    await settle();
    return root.text();
  };
  const words = { kind: "message", query: "Lisbon" } as const;
  root.draw(createElement(Page));
  await settle();
  try {
    assert.equal(await press("search"), "history");
    side.search.current = words;
    assert.equal(await press("details"), "details");
    assert.equal(side.search.current, words, "the details are only looked at in between");
    assert.equal(await press("details"), "none");
    assert.equal(side.search.current, undefined, "the next search starts empty");

    assert.equal(await press("details"), "details");
    assert.equal(await press("search"), "history");
    side.search.current = words;
    assert.equal(await press("search"), "details", "the history gives back what it lay over");
    assert.equal(side.search.current, undefined);
  } finally {
    root.unmount();
  }
});
