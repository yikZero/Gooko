import assert from "node:assert/strict";
import test from "node:test";
import { sameRows } from "../apps/desktop/src/sameRows.ts";

test("a list sent whole keeps the objects of the rows that did not change, so the sidebar draws only the others again", () => {
  const row = (id: string, title = id) => ({ id, title, row: { chips: [title] } });
  const had = [row("a"), row("b"), row("c")];
  const [a, b] = had;

  const moved = sameRows(had, [row("c", "new words"), row("a"), row("d"), row("b")]);
  assert.deepEqual(moved, [row("c", "new words"), row("a"), row("d"), row("b")]);
  assert.equal(moved[1], a);
  assert.equal(moved[3], b);

  assert.equal(sameRows(had, [row("a"), row("b"), row("c")]), had);
  assert.deepEqual(sameRows(had, [row("b"), row("a"), row("c")]), [b, a, had[2]]);
  assert.deepEqual(sameRows(had, [row("a"), row("b")]), [a, b]);
});
