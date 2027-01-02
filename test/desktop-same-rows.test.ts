import assert from "node:assert/strict";
import test from "node:test";
import { sameRows, sameValues } from "../apps/desktop/src/sameRows.ts";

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

test("a map made again keeps the values that did not change, so one more message draws only its own turn again", () => {
  const had = new Map([
    ["a", [{ id: "1" }]],
    ["b", [{ id: "2" }]],
  ]);
  const grown = sameValues(
    had,
    new Map([
      ["a", [{ id: "1" }]],
      ["b", [{ id: "2" }, { id: "3" }]],
      ["c", [{ id: "4" }]],
    ]),
  );
  assert.deepEqual([...grown.keys()], ["a", "b", "c"]);
  assert.equal(grown.get("a"), had.get("a"));
  assert.deepEqual(grown.get("b"), [{ id: "2" }, { id: "3" }]);
  assert.equal(sameValues(had, new Map([...had].map(([key, rows]) => [key, rows.map((row) => ({ ...row }))]))), had);
  // Another key is another map, also when it has nothing under it.
  assert.deepEqual([...sameValues<string | undefined>(new Map([["a", "1"]]), new Map([["b", undefined]]))], [["b", undefined]]);
  // One that is gone is not kept for the others' sake.
  assert.deepEqual([...sameValues(had, new Map([["b", [{ id: "2" }]]]))], [["b", [{ id: "2" }]]]);
});
