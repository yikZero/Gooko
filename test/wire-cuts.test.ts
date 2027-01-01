import assert from "node:assert/strict";
import { test } from "node:test";
import { extensionErrorEntry, fitUnsent } from "../src/conversation-fit.ts";
import { toPublicQueue } from "../src/conversation-queue.ts";
import { normalizeAskQuestions } from "../src/shared/ask-questions.ts";

test("what is cut for the wire never ends or starts on half of an emoji: a lone half is not JSON an iOS app can read", () => {
  const whole = (value: unknown) =>
    assert.ok(JSON.stringify(value).isWellFormed() && !/\\ud[89a-f][0-9a-f]{2}/i.test(JSON.stringify(value)), JSON.stringify(value).slice(0, 80));
  // Every place the cut can fall on, one character apart.
  for (let pad = 0; pad < 4; pad += 1) {
    const long = (length: number) => `${"x".repeat(pad)}${"😀".repeat(Math.ceil(length / 2) + 4)}`;
    whole(fitUnsent([{ id: "k1", mode: "follow_up", text: long(64 * 1024), createdAt: 0 }]));
    whole(extensionErrorEntry({ type: "extension_error", extensionPath: long(1024), event: long(128), error: long(2000) }));
    whole(toPublicQueue([{ id: "q1", mode: "followUp", text: long(8000) } as never]));
    whole(normalizeAskQuestions("c1", [{ question: long(400), header: long(40), options: [{ label: long(80), description: long(200) }, { label: "b" }] }]));
  }
});
