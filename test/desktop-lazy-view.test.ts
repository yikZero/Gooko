import assert from "node:assert/strict";
import test from "node:test";
import { lazyView } from "../apps/desktop/src/lazyView.ts";
import { createElement, reactRoot, settle } from "./react-root.ts";

const seen: object[] = [];

function Page(props: { readonly name: string }): string {
  seen.push(props);
  return `page ${props.name}`;
}

test("a view whose code arrives between its drawing and its effect is shown, not left on its fallback", async () => {
  let arrive = (_code: typeof Page) => {};
  const View = lazyView<{ readonly name: string }>(() => new Promise((resolve) => (arrive = resolve)));
  // The code is on its way already, as when it is fetched ahead.
  const first = reactRoot();
  first.draw(createElement(View, { name: "one", fallback: "wait" }));
  await settle();
  assert.equal(first.text(), "wait");

  const second = reactRoot(() => arrive(Page));
  second.draw(createElement(View, { name: "two", fallback: "wait" }));
  await settle();
  assert.deepEqual([first.text(), second.text()], ["page one", "page two"]);
  // A view gets its own props only: a fallback made anew each time would undo its memo.
  assert.deepEqual(
    seen.filter((props) => "fallback" in props),
    [],
  );
  first.unmount();
  second.unmount();
});
