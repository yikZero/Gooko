// How a long last reply is handed back to the assistant that gave the work out: what is kept, what it is told is left
// out, and that no cut leaves half a link, table row, code block or emoji.
import assert from "node:assert/strict";
import { test } from "node:test";
import { REPORTED_CHARS, reportedReply } from "../src/shared/reported-reply.ts";

const LEFT_OUT = /\n\n\[Gooko left out (\d+) characters here; get_task has the whole reply\]\n\n/;
const paragraphs = (count: number, words = 40) => Array.from({ length: count }, (_, i) => `Step ${i + 1}: ${"word ".repeat(words).trim()}.`).join("\n\n");

/** The beginning and the end of a cut reply, with the number of characters it says are missing. */
function parts(reply: string) {
  const [start, count, end] = reply.split(LEFT_OUT);
  assert.ok(start !== undefined && count !== undefined && end !== undefined, "says how much is left out");
  return { start, end, left: Number(count) };
}

test("a reply up to the limit is handed back as written, and one over it says what is missing", () => {
  const line = "这是结论。\n";
  const atLimit = line.repeat(REPORTED_CHARS).slice(0, REPORTED_CHARS);
  assert.equal(reportedReply("Done.", "get_task"), "Done.");
  assert.equal(reportedReply(atLimit, "get_task"), atLimit);

  const over = `${atLimit}x`;
  const { start, end, left } = parts(reportedReply(over, "get_task"));
  assert.ok(over.startsWith(start) && over.endsWith(end));
  assert.equal(start.length + left + end.length, over.length);
  assert.ok(left < REPORTED_CHARS / 3, `${left} left out for one character too many`);
});

test("a long reply keeps its result and its end, cut between paragraphs", () => {
  const text = `Fixed the login.\n\n${paragraphs(100)}\n\n## Not checked\n\nThe iOS app.\n\n## For you to decide\n\nShip it today?`;
  const reply = reportedReply(text, "get_task");
  const { start, end, left } = parts(reply);
  assert.match(start, /^Fixed the login\.\n\nStep 1:/);
  assert.match(start, /word\.$/);
  assert.match(end, /^Step \d+:/);
  assert.match(end, /## Not checked\n\nThe iOS app\.\n\n## For you to decide\n\nShip it today\?$/);
  assert.equal(start.length + left + end.length, text.length);
  assert.ok(start.length + end.length <= REPORTED_CHARS);
  assert.match(reportedReply(text, "get_assistant"), /; get_assistant has the whole reply\]/);
});

test("a code block cut through is closed and opened again; what follows it is no code", () => {
  const code = `\`\`\`ts\n${Array.from({ length: 600 }, (_, i) => `  const value${i} = ${i};`).join("\n")}\n\`\`\``;
  const { start, end } = parts(reportedReply(`Done.\n\n${code}\n\nNot checked: iOS.`, "get_task"));
  assert.match(start, /const value\d+ = \d+;\n```$/);
  assert.match(end, /^```\n {2}const value\d+ = \d+;\n/);
  assert.match(end, /\n```\n\nNot checked: iOS\.$/);
});

test("wherever the cut falls, links, table rows and emoji stay whole", () => {
  const link = "[the report](/tmp/a%20folder/report.pdf)";
  const url = "https://example.com/acme/app/pull/7";
  const signed = `https://example.com/report?signature=${"s".repeat(1200)}`;
  const row = `| 😀 check | ${link} | ${url} | passed |`;
  // One line without a break, and lines that only a line break parts.
  const run = `😀${link}，见 ${url}，`;
  for (let shift = 0; shift < 120; shift += 1) {
    for (const [text, whole] of [
      ["x".repeat(shift) + run.repeat(200), [link, url]],
      ["x".repeat(shift * 10) + `😀${signed} `.repeat(12), [signed]],
      [`${"x".repeat(shift)}\n${`${row}\n`.repeat(200)}`, [row]],
    ] as const) {
      const { start, end } = parts(reportedReply(text, "get_task"));
      assert.ok(start.isWellFormed() && end.isWellFormed(), "no half of an emoji");
      const rest = whole.reduce<string>((left, piece) => left.replaceAll(piece, ""), `${start}\n${end}`);
      assert.doesNotMatch(rest, /report|example|acme|passed|ss|\]\(/, `half of something at shift ${shift}`);
    }
  }
});

test("a line without any place to break is still cut, with both ends kept", () => {
  const { start, end, left } = parts(reportedReply(`A${"x".repeat(20_000)}Z`, "get_task"));
  assert.ok(start.startsWith("A") && end.endsWith("Z"));
  assert.equal(left, 20_002 - REPORTED_CHARS);
});
