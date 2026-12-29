// Subagents: a session hands out a question and goes on. What the subagent is sent and may do, how its answer comes back
// (in the turn that runs, or as a message that starts one), asking it more, and stopping it.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { toolNames, type WireReply, type WireRequest } from "../fixtures/mock-anthropic.ts";
import { type Stage, scenario } from "./stage.ts";
import { call, gate, newResults, wordsOf } from "./work.ts";

const SERVER = { gooko: { scheduler: true } };
const says = (text: string): WireReply => ({ text });
const hand = (prompt: string, more: Record<string, unknown> = {}) => call("start_subagent", { description: `Look: ${prompt}`, prompt, ...more });
const ask = (lab: Stage, id: string, message: string) => lab.settles(id, () => lab.send(id, { type: "prompt", message }));

/** The conversations of the subagents of this one, oldest first. */
const subagents = (lab: Stage, id: string) => lab.store.listConversations().filter((row) => row.kind === "run" && row.ownerConversation === id);
/** What each subagent says, by the first word of what it was asked last. */
function answers(lab: Stage, by: Record<string, WireReply | ((request: WireRequest) => WireReply)>) {
  const planned = lab.api.reply!;
  lab.api.reply = (request) => {
    if (lab.store.conversation(request.conversation ?? "")?.kind !== "run") return planned(request);
    const words = wordsOf(request);
    const key = Object.keys(by).sort((a, b) => words.lastIndexOf(b) - words.lastIndexOf(a))[0]!;
    const reply = by[key]!;
    return typeof reply === "function" ? reply(request) : reply;
  };
}
const jobs = (lab: Stage, id: string) => {
  const info = lab.host.conversationInfo(id) as { runningJobs?: number; pendingJobs?: number } | undefined;
  return { running: info?.runningJobs ?? 0, pending: info?.pendingJobs ?? 0 };
};
/** Every answer is in and the session has read it. */
const over = (lab: Stage, id: string) => lab.until(() => !jobs(lab, id).running && !jobs(lab, id).pending && !lab.host.isBusy(id), "the answers to be read");
const jobId = (request: WireRequest | undefined, at = 0) => (JSON.parse(newResults(request)[at]!.split("\n")[0]!) as { id: string }).id;

scenario("subagents/answer-wakes-the-session", SERVER, async (lab) => {
  const id = await lab.session();
  const held = gate();
  lab.plan(id, [{ calls: [hand("ALPHA where is it?")] }, says("I will tell you."), says("It is in a.ts.")]);
  answers(lab, { ALPHA: { text: "In a.ts:3.", hold: held.held } });
  await ask(lab, id, "SECRET-WISH: find it");
  assert.equal(jobs(lab, id).running, 1, "the session's turn ended while the subagent works");
  await lab.settles(id, async () => held.open());
  await over(lab, id);
  assert.match(wordsOf(lab.requests(id).at(-1)), /subagent "Look: ALPHA[^"]*": answered[\s\S]*In a\.ts:3\./);
  const [sub] = subagents(lab, id);
  const [sent] = lab.requests(sub!.id);
  assert.doesNotMatch(wordsOf(sent), /SECRET-WISH/, "it sees nothing of the conversation");
  const tools = toolNames(sent!).filter((name) => !name.startsWith("__"));
  assert.deepEqual(tools.toSorted(), ["find", "grep", "ls", "read"], "it can only read");
});

scenario("subagents/asked-again-it-remembers", SERVER, async (lab) => {
  const id = await lab.session();
  answers(lab, { ALPHA: says("First answer."), BETA: says("Second answer.") });
  lab.plan(id, [{ calls: [hand("ALPHA")] }, says("Waiting.")]);
  await ask(lab, id, "go");
  await over(lab, id);
  const first = jobId(lab.requests(id)[1]);
  lab.plan(id, [{ calls: [hand("BETA", { id: first })] }, says("Waiting.")]);
  await ask(lab, id, "ask it more");
  await over(lab, id);
  const [sub, ...others] = subagents(lab, id);
  assert.equal(others.length, 0, "the same subagent");
  const last = wordsOf(lab.requests(sub!.id).at(-1));
  assert.match(last, /ALPHA[\s\S]*First answer\.[\s\S]*BETA/);
  assert.match(wordsOf(lab.requests(id).at(-1)), /Second answer\./);
});

scenario("subagents/told-more-while-it-works", SERVER, async (lab) => {
  const id = await lab.session();
  const held = gate();
  answers(lab, { ALPHA: { calls: [call("ls", { path: "." })], hold: held.held }, BETA: says("Both answers.") });
  lab.plan(id, [{ calls: [hand("ALPHA")] }, says("Waiting.")]);
  await ask(lab, id, "go");
  lab.plan(id, [{ calls: [hand("BETA", { id: jobId(lab.requests(id)[1]) })] }, says("Told it.")]);
  await ask(lab, id, "tell it more");
  assert.equal(jobs(lab, id).running, 1, "still one at work");
  held.open();
  await over(lab, id);
  assert.match(wordsOf(lab.requests(id).at(-1)), /Both answers\./);
});

scenario("subagents/more-than-the-room-for-conversations", { ...SERVER, host: { maxProcesses: 2 } }, async (lab) => {
  const id = await lab.session();
  const held = gate();
  answers(lab, { ALPHA: { text: "Done.", hold: held.held } });
  lab.plan(id, [{ calls: Array.from({ length: 5 }, (_, at) => hand(`ALPHA ${at}`)) }, says("Five at work.")]);
  await ask(lab, id, "five at once");
  await lab.until(() => subagents(lab, id).filter((row) => lab.requests(row.id).length > 0).length === 5, "all five to ask the model");
  const other = await lab.session("Other");
  lab.plan(other, [says("Here.")]);
  await ask(lab, other, "are you there?");
  held.open();
  await over(lab, id);
  assert.equal(lab.store.listConversations().filter((row) => row.kind === "run" && row.status !== "archived").length, 0, "and all are put away");
});

scenario("subagents/stopped", SERVER, async (lab) => {
  const id = await lab.session();
  const held = gate();
  answers(lab, { ALPHA: { text: "Never read.", hold: held.held }, BETA: says("After the stop.") });
  lab.plan(id, [{ calls: [hand("ALPHA")] }, says("Waiting.")]);
  await ask(lab, id, "go");
  const [sub] = subagents(lab, id);
  await lab.until(() => lab.requests(sub!.id).length > 0, "it to work");
  const job = jobId(lab.requests(id)[1]);
  // Stopped and asked again in one go: the new question waits until the old turn is put away.
  lab.plan(id, [{ calls: [call("stop_job", { id: job })] }, { calls: [hand("BETA", { id: job }), hand("DELTA", { id: job })] }, says("Waiting.")]);
  await ask(lab, id, "stop it, ask something else");
  held.open();
  await over(lab, id);
  const words = wordsOf(lab.requests(id).at(-1));
  assert.match(words, /After the stop\./);
  assert.doesNotMatch(words, /Never read\./);
  const { log_path: log } = JSON.parse(
    lab
      .requests(id)
      .flatMap(newResults)
      .find((result) => result.includes("log_path"))!,
  ) as { log_path: string };
  assert.equal(readFileSync(log, "utf8"), "Never read.", "what it had said by then stays in its log");
  assert.match(lab.requests(id).flatMap(newResults).join("\n"), /did not take this/, "DELTA is refused, not lost with the turn that was stopped");
});

scenario("subagents/archived-with-its-session", SERVER, async (lab) => {
  const { id: project } = (await lab.gooko.handle("projects.save", { title: "Own folder", folders: [lab.repo], worktree: true }, "save", lab.client)) as {
    id: string;
  };
  const id = lab.gooko.createSession({ userId: lab.owner, project, title: "Own folder", origin: "owner" });
  await lab.until(() => lab.store.conversation(id)?.status === "ready", "the session's folder");
  const folder = lab.store.conversation(id)!.cwd;
  assert.notEqual(folder, lab.repo);
  const held = gate();
  answers(lab, { ALPHA: { text: "Too late.", hold: held.held } });
  lab.plan(id, [{ calls: [hand("ALPHA")] }, says("Waiting.")]);
  await ask(lab, id, "go");
  const [sub] = subagents(lab, id);
  await lab.until(() => lab.requests(sub!.id).length > 0, "it to work");
  await lab.gooko.archive(id, {});
  assert.equal(lab.host.isRunning(sub!.id), false);
  assert.equal(existsSync(folder), false, "nothing works in the folder any more, so it goes too");
  held.open();
});

scenario("subagents/an-update-waits-and-there-is-a-limit", SERVER, async (lab) => {
  const id = await lab.session();
  const held = gate();
  answers(lab, { ALPHA: { text: "Done.", hold: held.held } });
  lab.plan(id, [{ calls: Array.from({ length: 9 }, (_, at) => hand(`ALPHA ${at}`)) }, says("At work.")]);
  await ask(lab, id, "nine at once");
  assert.equal(newResults(lab.requests(id)[1]).filter((result) => /8 subagents already work here/.test(result)).length, 1);
  assert.equal(lab.gooko.inFlight().length, 8);
  held.open();
  await over(lab, id);
  assert.deepEqual(lab.gooko.inFlight(), []);
});

scenario("subagents/cut-off-it-tells-what-it-had", SERVER, async (lab) => {
  const id = await lab.session();
  const held = gate();
  const look = (path: string) => call("ls", { path });
  // Its last whole message is a bare step: what it said before that has to come back.
  const steps: WireReply[] = [{ text: "It starts in a.ts:3.", calls: [look(".")] }, { calls: [look("..")] }, { text: "", hold: held.held }];
  answers(lab, { ALPHA: () => steps.shift()! });
  lab.plan(id, [{ calls: [hand("ALPHA")] }, says("Waiting.")]);
  await ask(lab, id, "go");
  const [sub] = subagents(lab, id);
  await lab.until(() => lab.requests(sub!.id).length === 3, "its third step");
  lab.host.kill(sub!.id);
  await over(lab, id);
  held.open();
  assert.match(wordsOf(lab.requests(id).at(-1)), /did not finish: stopped midway[\s\S]*It starts in a\.ts:3\./);
});
