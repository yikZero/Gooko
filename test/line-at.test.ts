import assert from "node:assert/strict";
import { test } from "node:test";
import { lineAt } from "../apps/desktop/src/components/ui/lineAt.ts";

type Box = { readonly left: number; readonly top: number; readonly bottom: number };
const link = (...lines: Box[]) => ({ getClientRects: () => lines, getBoundingClientRect: () => "whole" }) as unknown as Element;
const FIRST = { left: 600, top: 200, bottom: 218 };
const SECOND = { left: 40, top: 224, bottom: 242 };

test("a tip stands at the line of a wrapped link that the pointer is on, not in the middle of the paragraph", () => {
  const at = (y?: number) => lineAt(link(FIRST, SECOND), y)?.getBoundingClientRect();
  assert.equal(at(210), FIRST);
  assert.equal(at(230), SECOND);
  // The room between two lines belongs to the link, too.
  assert.equal(at(223), SECOND);
  assert.equal(at(), FIRST, "for the keyboard, where the link begins");
  assert.equal(lineAt(link(FIRST), 210), undefined, "a link on one line is its own place");
});
