import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { inOrder, inPlace } from "../apps/desktop/src/rowOrder.ts";

describe("the assistants in the sidebar", () => {
  const ids = (rows: readonly { readonly id: string }[]) => rows.map(({ id }) => id);

  it("stay as they are while none was moved, or the server does not say", () => {
    assert.deepEqual(ids(inPlace([{ id: "main" }, { id: "oki" }, { id: "moko" }])), ["main", "oki", "moko"]);
  });

  it("stand where they were put, Gooko too", () => {
    const rows = [
      { id: "main", place: 1 },
      { id: "oki", place: 2 },
      { id: "moko", place: 0 },
    ];
    assert.deepEqual(ids(inPlace(rows)), ["moko", "main", "oki"]);
  });

  it("show the order just asked for, with one that came meanwhile last", () => {
    assert.deepEqual(ids(inOrder([{ id: "main" }, { id: "new" }, { id: "oki" }], ["oki", "main", "gone"])), ["oki", "main", "new"]);
  });
});
