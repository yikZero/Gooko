// A conversation that grew long: when its context is compacted, what the summary's request holds, what the model is sent
// after it, what goes to memory/, and what becomes of a message, a Stop or a failure meanwhile.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SUMMARY_SYSTEM_PROMPT } from "../../extensions/long-term-summary.ts";
import { personGookoDir } from "../../src/people.ts";
import { savePersonSettings } from "../../src/settings.ts";
import { localDate } from "../../src/shared/memory-notes.ts";
import { systemText, type WireReply, type WireRequest } from "../fixtures/mock-anthropic.ts";
import { gate, idle, inFolder, settled, shown, status, unsent } from "./control.ts";
import { type Stage, scenario } from "./stage.ts";
import { newResults } from "./work.ts";

const TIME = { timeout: 240_000 };
/** About 10,000 tokens: Pi keeps the newest 20,000 or so as they are, so three of these leave something to summarize. */
const LONG = (tag: string) => `${tag} ${"lorem ipsum dolor sit amet ".repeat(1500)}`;
const COMPACT_AT = 400_000;
const REMIND_AT = 360_000;
const FAILS: WireReply = { status: 400, error: { type: "invalid_request_error", message: "mock: no summary" } };
const CHECKPOINT = "## Open\n- LAB-CHECKPOINT send the report\n\n## Settled\n- (none)\n\n## Standing\n- short answers\n\n## Reference\n- (none)";

/** A summary that takes a moment, as a real one does: the turn before it is over for the apps by then. */
const slow = (text: string): WireReply => ({ text: [text.slice(0, 8), text.slice(8)], gapMs: 400 });

/** The conversation, with enough said in it for a summary. */
async function long(lab: Stage, id: string) {
  for (const tag of ["ALPHA", "BRAVO", "CHARLIE"]) await lab.settles(id, () => lab.send(id, { type: "prompt", message: LONG(tag) }));
}

/** The next answer reports a context of `tokens`, which is what Gooko goes by. */
async function grown(lab: Stage, id: string, tokens = COMPACT_AT, message = "and one more") {
  lab.api.inflateNext(id, tokens);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message }));
}

/** The same, for one whose summary is held back: it is busy until that is there. */
async function growing(lab: Stage, id: string) {
  lab.api.inflateNext(id, COMPACT_AT);
  await lab.send(id, { type: "prompt", message: "and one more" });
  await lab.until(() => summaries(lab, id).length === 1 && compacting(lab, id) && !streaming(lab, id), "the summary's request");
}

const ended = (lab: Stage, id: string) => lab.log(id).of("organized");
const compacted = (lab: Stage, id: string, times = 1) =>
  lab.until(() => ended(lab, id).length >= times && !lab.host.isBusy(id) && !compacting(lab, id), "the compaction to end", 60_000);
/** Why its memory could not be organized, as the person is told. */
const failures = (lab: Stage, id: string) =>
  lab.watch(id).flatMap((frame) => (frame.t === "state" && frame.state.organizeFailed ? [frame.state.organizeFailed.message] : []));
const compacting = (lab: Stage, id: string) => lab.now(id)?.is === "organizing";
/** A run goes on, also while its memory is organized. */
const streaming = (lab: Stage, id: string) => lab.log(id).view.turn?.after !== undefined;
/** The requests for a summary: Gooko's checkpoint, or Pi's own (the ones that offer no tools). */
const summaries = (lab: Stage, id: string) => lab.requests(id).filter((request) => ((request.body.tools as unknown[] | undefined) ?? []).length === 0);
const checkpoints = (lab: Stage, id: string) => summaries(lab, id).filter((request) => systemText(request).includes(SUMMARY_SYSTEM_PROMPT));
const said = (request: WireRequest | undefined) => JSON.stringify(request?.body.messages);
const tools = (request: WireRequest | undefined) => ((request?.body.tools as { name: string }[] | undefined) ?? []).map((tool) => tool.name);
const next = async (lab: Stage, id: string, message = "what is open?") => {
  await lab.settles(id, () => lab.send(id, { type: "prompt", message }));
  return lab.requests(id).at(-1);
};
const memory = (lab: Stage, file: string) => join(personGookoDir(lab.home, lab.owner), "memory", file);

// --- a session --------------------------------------------------------------------------------------------------------

scenario("compaction/of-a-session", TIME, async (lab) => {
  const id = await lab.session();
  await long(lab, id);
  const before = lab.requests(id).at(-1);
  lab.plan(id, [undefined, slow("## Goal\nLAB-SUMMARY what was said")]);
  await grown(lab, id);
  await compacted(lab, id);
  assert.equal(summaries(lab, id).length, 1);
  assert.equal(checkpoints(lab, id).length, 0, "a session gets the summary made for coding work");
  const after = await next(lab, id);
  assert.ok(said(after).includes("LAB-SUMMARY") && !said(after).includes("ALPHA"));
  assert.ok(said(after).includes("and one more"), "the newest messages stay as they are");
  assert.deepEqual(tools(after), tools(before), "the tools stay");
  assert.ok(said(after).includes("[Gooko client context]"), "the context of the device is told again");
  // Told once where the messages from before are, not with every message.
  const later = await next(lab, id, "and now?");
  assert.equal(said(later).split("This conversation was compacted").length, 2);
  assert.ok(
    shown(lab, id).some((line) => line.startsWith("user: ALPHA")),
    "the person keeps all of it",
  );
  // And the tools it is told of find them.
  const look = (name: string, input: Record<string, unknown>): WireReply => ({ calls: [{ name, input }] });
  const answer = () => newResults(lab.requests(id).at(-1)).at(-1)!;
  lab.plan(id, [look("recall_history", { query: "ALPHA" }), "Found."]);
  await next(lab, id, "what came first?");
  const [match] = (JSON.parse(answer()) as { matches: { seq: number; from: string; text: string }[] }).matches;
  assert.deepEqual([match?.from, match?.text.slice(0, 11)], ["person", "ALPHA lorem"]);
  lab.plan(id, [look("read_history", { seq: match!.seq, before: 0, after: 0 }), "Read."]);
  await next(lab, id, "and word for word?");
  assert.match(answer(), /person: ALPHA lorem ipsum/);
});

scenario("compaction/of-a-session-at-work", TIME, async (lab) => {
  const id = await lab.session();
  await long(lab, id);
  const bash = (command: string): WireReply => ({ calls: [{ name: "bash", input: { command } }] });
  lab.plan(id, [bash("echo LAB-ONE"), slow("## Goal\nLAB-SUMMARY in the middle"), bash("echo LAB-TWO"), "Worked."]);
  const before = lab.requests(id).length;
  await grown(lab, id, COMPACT_AT, "work");
  const [, summary, next, last, ...more] = lab.requests(id).slice(before);
  assert.deepEqual(summaries(lab, id), [summary], "between two steps, once");
  assert.ok(said(next).includes("LAB-SUMMARY in the middle") && said(next).includes("LAB-ONE") && !said(next).includes("ALPHA"));
  assert.equal(said(next).split("This conversation was compacted").length, 2, "it hears at once where the messages from before are");
  assert.ok(said(last).includes("LAB-TWO"), "the work goes on");
  assert.equal(said(last).split("This conversation was compacted").length, 2);
  assert.deepEqual(more, []);
  assert.equal(shown(lab, id).at(-1), "assistant: Worked.");
});

scenario("compaction/not-below-its-size", TIME, async (lab) => {
  const id = await lab.session();
  await long(lab, id);
  await grown(lab, id, COMPACT_AT - 60_000);
  await lab.quiet();
  assert.equal(ended(lab, id).length, 0);
});

// Its context reports a size past the limit, but there is nothing before the messages that are kept.
scenario("compaction/of-a-short-session", TIME, async (lab) => {
  const id = await lab.session();
  await grown(lab, id);
  await lab.quiet();
  assert.equal(shown(lab, id).at(-1), "assistant: echo: and one more", "the answer stays");
  await next(lab, id);
  assert.equal(summaries(lab, id).length, 0);
  assert.equal(shown(lab, id).at(-1), "assistant: echo: what is open?");
});

scenario("compaction/of-a-session-that-worked", TIME, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [
    { calls: [{ name: "write", input: { path: "a.txt", content: "one\n" } }] },
    { calls: [{ name: "read", input: { path: "AGENTS.md" } }] },
    { calls: [{ name: "edit", input: { path: "a.txt", edits: [{ oldText: "one", newText: "two" }] } }] },
    { calls: [{ name: "bash", input: { command: "seq 1 4000" } }] },
    "Worked.",
  ]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "work" }));
  await long(lab, id);
  lab.plan(id, [undefined, slow("## Goal\nLAB-SUMMARY worked")]);
  await grown(lab, id);
  await compacted(lab, id);
  const after = said(await next(lab, id));
  assert.match(after, /LAB-SUMMARY worked[\s\S]*<read-files>[^<]*AGENTS\.md[\s\S]*<modified-files>[^<]*a\.txt/, "which files it read and changed is kept");
  assert.equal(readFileSync(inFolder(lab, id, "a.txt"), "utf8"), "two\n");
});

scenario("compaction/a-message-meanwhile", TIME, async (lab) => {
  const id = await lab.session();
  await long(lab, id);
  const summary = gate();
  lab.plan(id, [undefined, { text: ["## Goal", "\nLAB-SUMMARY held"], hold: summary.opened }]);
  await growing(lab, id);
  const before = lab.seen(id, "ended");
  const asked = lab.requests(id).length;
  // As the server takes it from an app: answered at once, handed over when the summary is there.
  const ack = await lab.host.command("meanwhile", id, { type: "prompt", message: "are you there?" }, lab.client, undefined, true);
  assert.equal(status(ack), "accepted");
  assert.equal(lab.requests(id).length, asked, "nothing is asked before the summary is there");
  summary.open();
  await lab.until(() => shown(lab, id).some((line) => line.startsWith("assistant: echo: are you there?")), "the answer");
  await settled(lab, id, before);
  assert.ok(said(lab.requests(id).at(-1)).includes("LAB-SUMMARY held"));
  assert.equal(shown(lab, id).filter((line) => line === "user: are you there?").length, 1);
});

// The second joins the first one's turn or gets one of its own, by which of them is quicker.
scenario("compaction/two-messages-meanwhile", TIME, async (lab) => {
  const id = await lab.session();
  await long(lab, id);
  const summary = gate();
  lab.plan(id, [undefined, { text: ["## Goal", "\nLAB-SUMMARY held"], hold: summary.opened }]);
  await growing(lab, id);
  await lab.host.command("meanwhile", id, { type: "prompt", message: "are you there?" }, lab.client, undefined, true);
  await lab.host.command("meanwhile-2", id, { type: "follow_up", message: "and this" }, lab.client, undefined, true);
  summary.open();
  await lab.until(() => shown(lab, id).some((line) => line.startsWith("assistant: echo: and this")), "both to be answered");
  await idle(lab, id);
  assert.ok(said(lab.requests(id).at(-1)).includes("LAB-SUMMARY held"));
  const own = shown(lab, id).filter((line) => line.startsWith("user: ") && !line.includes("lorem"));
  assert.deepEqual(own, ["user: and one more", "user: are you there?", "user: and this"], "each once, in order");
});

scenario("compaction/stopped", TIME, async (lab) => {
  const id = await lab.session();
  await long(lab, id);
  lab.plan(id, [undefined, { text: ["## Goal", "\nnever"], hold: new Promise(() => {}) }]);
  await growing(lab, id);
  const ack = await lab.send(id, { type: "abort" });
  assert.equal(status(ack), "accepted");
  await lab.until(() => !compacting(lab, id), "the compaction to stop");
  await idle(lab, id);
  const after = await next(lab, id);
  assert.ok(said(after).includes("ALPHA"), "the conversation is as it was");
  assert.ok(!said(after).includes("never"));
});

scenario("compaction/stopped-with-a-message-waiting", TIME, async (lab) => {
  const id = await lab.session();
  await long(lab, id);
  lab.plan(id, [undefined, { text: ["## Goal", "\nnever"], hold: new Promise(() => {}) }]);
  await growing(lab, id);
  await lab.host.command("meanwhile", id, { type: "prompt", message: "are you there?" }, lab.client, undefined, true);
  await lab.send(id, { type: "abort" });
  await lab.until(() => !compacting(lab, id), "the compaction to stop");
  await idle(lab, id);
  assert.deepEqual(shown(lab, id).slice(6), ["user: and one more", "assistant: echo: and one more"]);
  assert.deepEqual(unsent(lab, id), [{ mode: "follow_up", text: "are you there?" }], "the person gets it back");
});

scenario("compaction/of-a-session-refused", TIME, async (lab) => {
  const id = await lab.session();
  await long(lab, id);
  lab.plan(id, [undefined, FAILS]);
  await grown(lab, id);
  await compacted(lab, id);
  const after = await next(lab, id);
  assert.match(failures(lab, id).join(), /mock: no summary/, "the person sees why");
  assert.ok(said(after).includes("ALPHA"), "nothing is lost");
  // The next turn past the size tries once more.
  lab.plan(id, [undefined, slow("## Goal\nLAB-SUMMARY second try")]);
  await grown(lab, id);
  await compacted(lab, id, 2);
  assert.ok(said(await next(lab, id)).includes("LAB-SUMMARY second try"));
});

scenario("compaction/asked-for-by-the-person", TIME, async (lab) => {
  const id = await lab.session();
  await long(lab, id);
  const requests = lab.requests(id).length;
  lab.plan(id, [slow("## Goal\nLAB-SUMMARY as asked")]);
  assert.equal(status(await lab.send(id, { type: "prompt", message: "/compact the trains" })), "accepted");
  await compacted(lab, id);
  assert.equal(lab.requests(id).length, requests + 1, "only for the summary");
  assert.ok(said(lab.requests(id).at(-1)).includes("the trains"), "what to keep in view");
  assert.ok(!shown(lab, id).some((line) => line.includes("/compact")), "it is no message");
  assert.ok(said(await next(lab, id)).includes("LAB-SUMMARY as asked"));
  // With nothing to compact, the person hears so.
  const short = await lab.session();
  await lab.send(short, { type: "prompt", message: "/compact" });
  await lab.until(() => /Nothing to compact/.test(failures(lab, short).join()), "the reason");
});

// --- a conversation that never ends -----------------------------------------------------------------------------------

scenario("compaction/of-gookos-own-conversation", TIME, async (lab) => {
  const id = lab.main;
  await long(lab, id);
  const before = lab.requests(id).at(-1);
  const today = localDate();
  lab.plan(id, [
    undefined,
    slow(
      `${CHECKPOINT}\n\n## To remember\n- ${today} Alice prefers LAB-NOTE trains\n- (none)\n- a line without a date\n- ${today} her password is hunter2hunter2 sk-ant-${"a1B2".repeat(12)}\n`,
    ),
  ]);
  await grown(lab, id);
  await compacted(lab, id);
  assert.equal(checkpoints(lab, id).length, 1);
  assert.ok(said(checkpoints(lab, id)[0]).includes("ALPHA"));
  const notes = readFileSync(memory(lab, "conversation-notes.md"), "utf8");
  assert.deepEqual(
    notes.split("\n").filter((line) => line.startsWith("- ")),
    [`- ${today} Alice prefers LAB-NOTE trains`],
    "neither what has no date nor a password",
  );
  assert.ok(!notes.includes("sk-ant-"), "no key is written to memory");
  const after = await next(lab, id);
  assert.ok(said(after).includes("LAB-CHECKPOINT") && !said(after).includes("## To remember"));
  assert.ok(!said(after).includes("ALPHA"));
  assert.deepEqual(tools(after), tools(before));
  assert.ok(said(after).includes("[Gooko client context]"));
});

scenario("compaction/a-second-one", TIME, async (lab) => {
  const id = lab.main;
  await long(lab, id);
  lab.plan(id, [undefined, slow(`${CHECKPOINT}\n\n## To remember\n- ${localDate()} LAB-FILED once\n`)]);
  await grown(lab, id);
  await compacted(lab, id);
  await lab.restart(id);
  await long(lab, id);
  lab.plan(id, [undefined, slow("DEL 1\nADD Open LAB-SECOND")]);
  await grown(lab, id);
  await compacted(lab, id, 2);
  const second = said(checkpoints(lab, id)[1]);
  assert.ok(second.includes("<previous-checkpoint>") && second.includes("LAB-CHECKPOINT"));
  assert.ok(!second.includes("LAB-FILED"), "what is in memory already is not summarized again");
  const after = said(await next(lab, id));
  assert.ok(after.includes("LAB-SECOND") && !after.includes("LAB-CHECKPOINT"));
});

scenario("compaction/after-a-new-start", TIME, async (lab) => {
  const id = lab.main;
  await long(lab, id);
  lab.plan(id, [undefined, slow(CHECKPOINT)]);
  await grown(lab, id);
  await compacted(lab, id);
  await lab.restart(id);
  const after = said(await next(lab, id));
  assert.ok(after.includes("LAB-CHECKPOINT") && !after.includes("ALPHA"));
});

scenario("compaction/a-checkpoint-far-too-long", TIME, async (lab) => {
  const id = lab.main;
  await long(lab, id);
  lab.plan(id, [undefined, slow(`## Open\n(none)\n\n## Settled\n${"- a line that goes on for a while\n".repeat(900)}`), slow(CHECKPOINT)]);
  await grown(lab, id);
  await compacted(lab, id);
  assert.equal(checkpoints(lab, id).length, 2, "it is asked to shorten it");
  const after = said(await next(lab, id));
  assert.ok(after.includes("LAB-CHECKPOINT") && !after.includes("goes on for a while"));
});

for (const [name, replies, asked] of [
  ["refused-once", [FAILS, slow(CHECKPOINT)], 2],
  ["refused-twice", [FAILS, FAILS, slow("## Goal\nLAB-FALLBACK")], 2],
  ["cut-off-at-the-limit", [{ text: "## Open\n- half", stop: "max_tokens" }, slow("## Goal\nLAB-FALLBACK")], 1],
  ["no-checkpoint", ["I would rather chat.", slow("## Goal\nLAB-FALLBACK")], undefined],
  ["refused-altogether", [FAILS, FAILS, FAILS], 2],
] as const satisfies readonly (readonly [string, readonly (WireReply | string)[], number | undefined])[]) {
  scenario(`compaction/a-checkpoint-${name}`, TIME, async (lab) => {
    const id = lab.main;
    await long(lab, id);
    lab.plan(id, [undefined, ...replies]);
    await grown(lab, id);
    await compacted(lab, id);
    if (asked !== undefined) assert.equal(checkpoints(lab, id).length, asked);
    assert.equal(summaries(lab, id).length, name === "no-checkpoint" ? 2 : replies.length);
    const after = said(await next(lab, id));
    assert.equal(failures(lab, id).length > 0, name === "refused-altogether");
    if (name === "refused-altogether") assert.ok(after.includes("ALPHA"), "nothing is lost");
    else assert.ok(after.includes(name === "refused-once" ? "LAB-CHECKPOINT" : "LAB-FALLBACK"));
  });
}

scenario("compaction/notes-in-pis-own-summary", TIME, async (lab) => {
  const id = lab.main;
  await long(lab, id);
  lab.plan(id, [undefined, FAILS, FAILS, slow(`## Goal\nLAB-FALLBACK\n\n## To remember\n- ${localDate()} LAB-NOTE from the fallback\n`)]);
  await grown(lab, id);
  await compacted(lab, id);
  assert.ok(existsSync(memory(lab, "conversation-notes.md")));
  assert.match(readFileSync(memory(lab, "conversation-notes.md"), "utf8"), /^- \d{4}-\d\d-\d\d LAB-NOTE from the fallback$/m);
});

scenario("compaction/the-reminder-to-save-memories", TIME, async (lab) => {
  const id = lab.main;
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "hello" }));
  await grown(lab, id, REMIND_AT);
  const reminders = () => said(lab.requests(id).at(-1)).split("will be compacted soon").length - 1;
  assert.equal(reminders(), 0);
  // Each answer reports its own context, so the size is told again.
  await grown(lab, id, REMIND_AT, "what else?");
  assert.equal(reminders(), 1);
  await grown(lab, id, REMIND_AT, "and then?");
  assert.equal(reminders(), 1, "once until it is compacted");
  await lab.restart(id);
  await grown(lab, id, REMIND_AT, "and after a new start?");
  assert.equal(reminders(), 1, "nor again by a new start");
});

scenario("compaction/no-reminder-with-capturing-off", TIME, async (lab) => {
  const id = lab.main;
  savePersonSettings(lab.home, lab.owner, { switches: { memoryCapture: false } });
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "hello" }));
  await grown(lab, id, REMIND_AT);
  await grown(lab, id, REMIND_AT, "what else?");
  assert.ok(!said(lab.requests(id).at(-1)).includes("will be compacted soon"));
});

// --- left alone -------------------------------------------------------------------------------------------------------

scenario("compaction/left-alone", TIME, async (lab) => {
  const id = lab.main;
  await long(lab, id);
  await grown(lab, id, 260_000);
  await lab.quiet();
  assert.equal(ended(lab, id).length, 0, "not at once");
  lab.plan(id, [CHECKPOINT]);
  await lab.host.internal(id, "/gooko-tidy", 60_000);
  await compacted(lab, id);
  assert.equal(checkpoints(lab, id).length, 1);
  assert.ok(said(await next(lab, id)).includes("LAB-CHECKPOINT"));
  assert.ok(!shown(lab, id).some((line) => line.includes("gooko-tidy")), "it is no message of the person's");
});

scenario("compaction/left-alone-while-small", TIME, async (lab) => {
  const id = lab.main;
  await long(lab, id);
  await lab.host.internal(id, "/gooko-tidy", 60_000);
  await lab.quiet();
  assert.equal(summaries(lab, id).length, 0);
  await next(lab, id);
});

scenario("compaction/a-message-while-it-is-tidied", TIME, async (lab) => {
  const id = lab.main;
  await long(lab, id);
  await grown(lab, id, 260_000);
  const summary = gate();
  lab.plan(id, [{ text: [CHECKPOINT, "\n"], hold: summary.opened }]);
  const tidy = lab.host.internal(id, "/gooko-tidy", 60_000);
  await lab.until(() => checkpoints(lab, id).length === 1, "the checkpoint's request");
  await tidy;
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "are you there?" }));
  assert.ok(
    shown(lab, id).some((line) => line.startsWith("assistant: echo: are you there?")),
    "answered while the summary is written",
  );
  assert.ok(!said(lab.requests(id).at(-1)).includes("LAB-CHECKPOINT"));
  summary.open();
  await compacted(lab, id);
  const after = said(await next(lab, id));
  assert.ok(after.includes("LAB-CHECKPOINT") && after.includes("are you there?") && !after.includes("ALPHA"));
});

scenario("compaction/of-a-session-in-its-project", TIME, async (lab) => {
  const id = await lab.session();
  await long(lab, id);
  // Rules changed since it began: the next request after a compaction, like any other, keeps the prompt it had.
  writeFileSync(join(lab.repo, "AGENTS.md"), "# Repository rules\n\nLAB-CHANGED use tabs.\n");
  lab.plan(id, [undefined, slow("## Goal\nLAB-SUMMARY")]);
  await grown(lab, id);
  await compacted(lab, id);
  assert.ok(!systemText((await next(lab, id))!).includes("LAB-CHANGED"));
});
