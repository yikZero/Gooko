import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { moveRowId, rowShifts } from "../apps/desktop/src/rowOrder.ts";

describe("moveRowId", () => {
  const ids = ["a", "b", "c", "d"];

  it("moves an item down to the slot before a later item", () => {
    assert.deepEqual(moveRowId(ids, "a", 3), ["b", "c", "a", "d"]);
  });

  it("moves an item up and to either end", () => {
    assert.deepEqual(moveRowId(ids, "d", 1), ["a", "d", "b", "c"]);
    assert.deepEqual(moveRowId(ids, "c", 0), ["c", "a", "b", "d"]);
    assert.deepEqual(moveRowId(ids, "a", 4), ["b", "c", "d", "a"]);
  });

  it("keeps the order when dropped on its own slots or when the id is unknown", () => {
    assert.deepEqual(moveRowId(ids, "b", 1), ids);
    assert.deepEqual(moveRowId(ids, "b", 2), ids);
    assert.deepEqual(moveRowId(ids, "x", 0), ids);
  });
});

describe("rowShifts", () => {
  it("lays rows of other heights out in the new order without one over another", () => {
    // 2 between the first two, and a row of 30 that is not theirs between the last two.
    const rows = [
      { top: 100, height: 48 },
      { top: 150, height: 32 },
      { top: 212, height: 48 },
    ];
    assert.deepEqual(rowShifts(rows, 0, 3), [112, -50, -78]);
    assert.deepEqual(rowShifts(rows, 2, 0), [50, 78, -112]);
    assert.deepEqual(rowShifts(rows, 1, 1), [0, 0, 0]);
  });
});
