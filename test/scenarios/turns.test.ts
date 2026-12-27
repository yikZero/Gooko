// Turns: tools in a row and at once, tools that fail, thinking, long output, and answers that end badly.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { shown, stops, streamed } from "./control.ts";
import { type Stage, scenario } from "./stage.ts";
import { newResults } from "./work.ts";

const tool = (name: string, input: unknown) => `[TOOLJSON:${name}:${JSON.stringify(input)}]`;
/** What each request after the first told the model of its calls. */
const results = (lab: Stage, id: string) =>
  lab
    .requests(id)
    .slice(1)
    .map((request) => newResults(request));
/** Which of the tool results the person sees are failures. */
const failed = (lab: Stage, id: string) =>
  lab.host.history(id, Number.MAX_SAFE_INTEGER, 200).flatMap((entry) => (entry.kind === "tool_result" ? [entry.isError] : []));

scenario("turns/tools-in-a-row", {}, async (lab) => {
  const id = await lab.session();
  const cwd = lab.store.conversation(id)!.cwd;
  lab.plan(id, [
    { text: "Looking.", calls: [{ name: "read", input: { path: "AGENTS.md" } }] },
    { calls: [{ name: "write", input: { path: "notes/a.txt", content: "one\ntwo\nthree\n" } }] },
    { calls: [{ name: "edit", input: { path: "notes/a.txt", edits: [{ oldText: "two", newText: "2" }] } }] },
    { calls: [{ name: "bash", input: { command: "cat notes/a.txt && echo err >&2 && pwd", description: "Show the file" } }] },
    { text: "All done." },
  ]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "change the file" }));
  assert.equal(readFileSync(join(cwd, "notes/a.txt"), "utf8"), "one\n2\nthree\n");
  const told = results(lab, id).flat();
  assert.equal(told.length, 4);
  assert.match(told[0]!, /LAB-REPO-AGENTS-MD/);
  assert.match(told[3]!, /^one\n2\nthree\nerr\n\/.*repo\n$/, "output and errors of a command, run in the session's folder");
  assert.deepEqual(failed(lab, id), [false, false, false, false]);
  assert.equal(shown(lab, id).at(-1), "assistant: All done.");
});

scenario("turns/tool-failures", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [
    { calls: [{ name: "read", input: { path: "missing.txt" } }] },
    { calls: [{ name: "bash", input: { command: "echo before; exit 3" } }] },
    { calls: [{ name: "edit", input: { path: "AGENTS.md", edits: [{ oldText: "not there", newText: "x" }] } }] },
    { calls: [{ name: "no_such_tool", input: {} }] },
    { calls: [{ name: "read", input: { wrong: 1 } }] },
    { calls: [{ name: "bash", input: { command: "sleep 5", timeout: 1 } }] },
    { text: "Gave up." },
  ]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "try things" }));
  const told = results(lab, id).flat();
  for (const [i, why] of [/missing\.txt/, /before[\s\S]*code 3/, /AGENTS\.md/, /no_such_tool/, /path/, /timed out/].entries()) assert.match(told[i] ?? "", why);
  assert.deepEqual(failed(lab, id), Array(6).fill(true), "the person sees each as failed");
  assert.equal(shown(lab, id).at(-1), "assistant: Gave up.", "the turn goes on after each");
});

scenario("turns/parallel-calls", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [
    { calls: ["AGENTS.md", ".pi/APPEND_SYSTEM.md", "missing"].map((path) => ({ name: "read", input: { path } })) },
    {
      calls: [
        { name: "bash", input: { command: "echo first > order.txt" } },
        { name: "bash", input: { command: "echo second >> order.txt" } },
        { name: "read", input: { path: "order.txt" } },
      ],
    },
    { text: "Read." },
  ]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "several at once" }));
  const [reads, inTurn] = results(lab, id);
  assert.equal(reads?.length, 3);
  for (const [i, text] of [/LAB-REPO-AGENTS-MD/, /LAB-REPO-APPEND-SYSTEM-MD/, /no such file/].entries())
    assert.match(reads[i]!, text, "each result at its call");
  assert.equal(inTurn?.[2], "first\nsecond\n", "commands of one message run in their order, and a read waits for them");
});

scenario("turns/thinking-and-pieces", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [
    { thinking: "The person wants a list.", text: "Let me look.", calls: [{ name: "bash", input: { command: "echo hi" } }] },
    { thinking: "Now I know.", text: ["Here ", "it ", "is: **hi**"], gapMs: 150 },
  ]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "think about it" }));
  assert.equal(streamed(lab, id), "The person wants a list.Let me look.Now I know.Here it is: **hi**");
  const answers = lab.host.history(id, Number.MAX_SAFE_INTEGER, 200).flatMap((entry) => (entry.kind === "assistant" ? [entry.parts] : []));
  assert.deepEqual(
    answers.map((parts) => parts.map((part) => (part.type === "tool_call" ? part.name : part.text))),
    [
      ["The person wants a list.", "Let me look.", "bash"],
      ["Now I know.", "Here it is: **hi**"],
    ],
  );
  // The provider refuses the results of calls whose thinking does not come back as it was signed.
  const thinking = (lab.requests(id)[1]!.body.messages as { role: string; content: Record<string, unknown>[] }[])
    .find((message) => message.role === "assistant")
    ?.content.at(0);
  assert.deepEqual([thinking?.thinking, typeof thinking?.signature], ["The person wants a list.", "string"]);
});

scenario("turns/long-output", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [
    { calls: [{ name: "bash", input: { command: "for i in $(seq 1 6000); do echo line $i of a long output; done" } }] },
    { calls: [{ name: "bash", input: { command: "seq 1 5000 > long.txt; head -c 300000 /dev/zero | tr '\\\\0' x > wide.txt" } }] },
    { calls: [{ name: "read", input: { path: "long.txt" } }] },
    { calls: [{ name: "read", input: { path: "long.txt", offset: 2001, limit: 5 } }] },
    { calls: [{ name: "read", input: { path: "long.txt", offset: 9000 } }] },
    { calls: [{ name: "read", input: { path: "wide.txt" } }] },
    { text: "Long." },
  ]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "print a lot" }));
  const [printed, , start, middle, past, wide] = results(lab, id).flat();
  assert.ok(printed!.length < 60_000 && printed!.includes("line 6000 of a long output") && !printed!.includes("line 1 of"), "the end of a long output");
  const file = /Full output: (\S+?)\]/.exec(printed!)?.[1];
  assert.equal(readFileSync(file!, "utf8").trim().split("\n").length, 6000, "all of it is in the file it names");
  assert.match(start!, /^1\n2\n[\s\S]*\n2000\n[\s\S]*offset=2001/, "a long file from its start, and where to go on");
  assert.match(middle!, /^2001\n2002\n2003\n2004\n2005\n[\s\S]*offset=2006/);
  assert.match(past!, /beyond end of file/);
  assert.ok(wide!.length < 1_000, "a line too long is not sent");
});

scenario("turns/tool-progress", {}, async (lab) => {
  const id = await lab.session();
  await lab.settles(id, () =>
    lab.send(id, { type: "prompt", message: `slowly ${tool("bash", { command: "for i in 1 2 3; do echo step $i; sleep 0.6; done" })}` }),
  );
  const tails = lab
    .watch(id)
    .flatMap((frame) =>
      frame.t === "live" && (frame.event as { type: string }).type === "tool_execution_update" ? [(frame.event as { tail?: string }).tail] : [],
    );
  assert.equal(tails.at(-1), "step 3");
  assert.ok(new Set(tails).size >= 2, "lines came while it ran");
});

scenario("turns/leaked-tool-call", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [
    { text: ['I will run it.\n<invoke name="bash">\n', '<parameter name="command">ls</parameter>\n</invoke>', "\nand on", " and on"], gapMs: 400 },
  ]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "write a call as text" }));
  const cut = lab.host.history(id, Number.MAX_SAFE_INTEGER, 200).findLast((entry) => entry.kind === "assistant");
  assert.ok(cut?.kind === "assistant");
  assert.deepEqual(cut.stop, { kind: "aborted", leakedToolCall: "bash" }, "it is cut off there, and says why");
  assert.ok(!streamed(lab, id).includes("and on and on"));
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "go on" }));
  assert.ok(!JSON.stringify(lab.requests(id).at(-1)?.body.messages).includes("<invoke"), "the model does not see its own mistake again");
  assert.deepEqual(stops(lab, id), ["aborted", "end"]);
});

scenario("turns/refusal-and-length", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ text: "Half of an ans", stop: "max_tokens" }]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "long answer" }));
  lab.plan(id, [{ text: "No.", stop: "refusal" }]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "something bad" }));
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "something else" }));
  assert.deepEqual(stops(lab, id), ["length", "error", "end"], "the person sees that one was cut and one refused");
  assert.equal(shown(lab, id)[1], "assistant: Half of an ans");
});
