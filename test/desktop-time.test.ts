// How long ago a list says something happened (apps/desktop/src/time.ts), over the cases iOS runs too.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { agoOf } from "../apps/desktop/src/time.ts";

const { cases } = JSON.parse(readFileSync(new URL("./fixtures/relative-times.json", import.meta.url), "utf8")) as {
  cases: { why: string; at: string; now: string; is: string; count?: number; withYear?: true }[];
};

test("yesterday is the day before, not anything 24 to 48 hours old, and an old date says which year", () => {
  for (const { why, at, now, ...expected } of cases) assert.deepEqual(agoOf(Date.parse(at), Date.parse(now)), expected, why);
});
