import assert from "node:assert/strict";
import test from "node:test";
import { useReadAfter } from "../apps/desktop/src/views/session/useReadAfter.ts";
import { createElement, reactRoot, settle } from "./react-root.ts";

let reads = 0;

interface TabProps {
  readonly facts?: string;
  readonly asking?: boolean;
  readonly shown?: boolean;
  readonly loading?: boolean;
}

function Tab({ facts, asking = false, shown = true, loading = false }: TabProps) {
  useReadAfter(facts, { asking, shown, loading }, () => {
    reads += 1;
  });
  return null;
}

test("a session's changes are read once for each answer about it, and not again for one that failed quietly", async () => {
  const root = reactRoot();
  const after = async (props: TabProps) => {
    root.draw(createElement(Tab, props));
    await settle();
    return reads;
  };
  // Opened with a kept answer while it is asked again: read when the new one is here, once.
  assert.equal(await after({ facts: "working 1", asking: true }), 0);
  assert.equal(await after({ facts: "working 2" }), 1);
  // The window came back without a connection: asked and failed, the facts are the same.
  assert.equal(await after({ facts: "working 2", asking: true }), 1);
  assert.equal(await after({ facts: "working 2" }), 1);
  // Asked for by hand, it is read again even if the answer failed, once.
  assert.equal(await after({ facts: "working 2", asking: true, loading: true }), 1);
  assert.equal(await after({ facts: "working 2", loading: true }), 1);
  assert.equal(await after({ facts: "working 2" }), 2);
  // The branch instead, then its worktree is set up again.
  assert.equal(await after({ facts: "branch 2" }), 3);
  assert.equal(await after({}), 3);
  assert.equal(await after({ facts: "branch 2" }), 4);
  // Another scope chosen while the session is asked about, which can take as long as GitHub does: read now if there is
  // nothing to show, else with the answer.
  assert.equal(await after({ facts: "working 2", asking: true, shown: false }), 5);
  assert.equal(await after({ facts: "working 2", asking: true }), 5);
  assert.equal(await after({ facts: "branch 2", asking: true }), 5);
  assert.equal(await after({ facts: "branch 3" }), 6);
  root.unmount();
});
