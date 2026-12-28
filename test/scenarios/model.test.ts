// The model and thinking level of a conversation: chosen before it starts, between turns, while one runs or while a
// message waits, and the tokens a turn is said to have used.
import assert from "node:assert/strict";
import type { ConversationState } from "../../src/protocol.ts";
import { LAB_MODEL } from "../e2e/prompt-lab.ts";
import { idle, midAnswer, release, settled, shown, started, waitingCall } from "./control.ts";
import { type Stage, scenario } from "./stage.ts";

const OTHER = "anthropic/claude-haiku-4-5";

/** What the apps show as chosen. */
const chosen = (lab: Stage, id: string) => {
  const state = lab.watch(id).findLast((frame) => frame.t === "state") as { state: ConversationState } | undefined;
  return { model: state?.state.model, thinking: state?.state.thinkingLevel };
};
/** What the requests asked for: the model and how much it is to think (told anew among the messages when it changes). */
const asked = (lab: Stage, id: string) =>
  lab.requests(id).map(({ body }) => {
    const told = (body.messages as { output_config?: object }[]).findLast((message) => message.output_config)?.output_config;
    return `${body.model} ${JSON.stringify((body.thinking as { budget_tokens?: number } | undefined)?.budget_tokens ?? told ?? body.output_config ?? null)}`;
  });
const models = (lab: Stage, id: string) => lab.requests(id).map((request) => `anthropic/${request.body.model}`);
const turn = (lab: Stage, id: string, message: string) => lab.settles(id, () => lab.send(id, { type: "prompt", message }));

scenario("model/the-list", {}, async (lab) => {
  const id = await lab.session();
  const list = await lab.host.availableModels();
  const lines = list.map((model) => `${model.provider}/${model.id}`);
  assert.ok(lines.includes(LAB_MODEL) && lines.includes(OTHER));
  // Which models there are is the catalog's; this is what an app reads of one.
  const one = list.find((model) => `${model.provider}/${model.id}` === LAB_MODEL)!;
  assert.deepEqual([one.name, one.reasoning, one.input, one.contextWindow], ["Claude Sonnet 5.5", true, ["text", "image"], 1_000_000]);
  await turn(lab, id, "hello");
  assert.deepEqual(models(lab, id), [LAB_MODEL]);
});

scenario("model/chosen-before-it-starts", {}, async (lab) => {
  const id = await lab.session();
  await lab.host.setModel(id, OTHER, "low");
  const low = { model: OTHER, thinking: "low" };
  assert.deepEqual(chosen(lab, id), low);
  await turn(lab, id, "hello");
  assert.deepEqual(models(lab, id), [OTHER]);
  assert.deepEqual(chosen(lab, id), low);
  assert.deepEqual(asked(lab, id), ["claude-haiku-4-5 2048"]);
  // A new start keeps it.
  await lab.restart(id);
  await turn(lab, id, "still there?");
  assert.deepEqual(models(lab, id), [OTHER, OTHER]);
  assert.equal(asked(lab, id)[1], asked(lab, id)[0]);
});

scenario("model/chosen-between-turns", {}, async (lab) => {
  const id = await lab.session();
  await turn(lab, id, "one");
  await lab.host.setModel(id, OTHER);
  assert.equal(chosen(lab, id).model, OTHER);
  await turn(lab, id, "two");
  await lab.host.setModel(id, LAB_MODEL);
  await turn(lab, id, "three");
  assert.deepEqual(models(lab, id), [LAB_MODEL, OTHER, LAB_MODEL]);
  assert.equal(asked(lab, id)[2], asked(lab, id)[0], "it thinks as much as before");
  assert.equal(shown(lab, id).length, 6, "a change of the model is no message");
});

scenario("model/chosen-while-it-answers", {}, async (lab) => {
  const id = await lab.session();
  const held = await midAnswer(lab, id, "a long story");
  await lab.host.setModel(id, OTHER);
  assert.equal(chosen(lab, id).model, OTHER, "shown at once");
  await lab.send(id, { type: "follow_up", message: "then this" });
  const before = lab.seen(id, "agent_settled");
  held.open();
  await settled(lab, id, before);
  await turn(lab, id, "and now?");
  assert.deepEqual(models(lab, id), [LAB_MODEL, OTHER, OTHER], "from the next request on");
});

scenario("model/chosen-while-a-command-runs", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ calls: [waitingCall("job")] }, "It ran."]);
  await lab.send(id, { type: "prompt", message: "run the job" });
  await started(lab, id, "job");
  await lab.host.setModel(id, OTHER, "high");
  const before = lab.seen(id, "agent_settled");
  release(lab, id, "job");
  await settled(lab, id, before);
  assert.deepEqual(asked(lab, id).slice(1), ["claude-haiku-4-5 16384"], "the turn goes on with it");
  await turn(lab, id, "and now?");
  assert.equal(models(lab, id).at(-1), OTHER);
});

scenario("model/how-much-it-thinks", { timeout: 180_000 }, async (lab) => {
  const id = await lab.session();
  await turn(lab, id, "by default");
  // This model thinks at least a little: what is less is shown as, and asked for as, the least it does.
  const given: [string, string][] = [
    ["off", "low"],
    ["minimal", "low"],
    ["low", "low"],
    ["medium", "medium"],
    ["high", "high"],
    ["xhigh", "xhigh"],
    ["max", "max"],
  ];
  assert.equal(chosen(lab, id).thinking, "medium");
  for (const [level, expected] of given) {
    await lab.host.setModel(id, LAB_MODEL, level);
    assert.equal(chosen(lab, id).thinking, expected, level);
    await turn(lab, id, level);
  }
  const effort = (level: string) => `claude-sonnet-5-5 {"effort":"${level}"}`;
  assert.deepEqual(asked(lab, id), ["medium", ...given.map(([, level]) => level)].map(effort));
});

// A model that thinks less than was chosen: what it is given, and what comes back with the first one.
scenario("model/that-cannot-think-that-much", {}, async (lab) => {
  const id = await lab.session();
  await lab.host.setModel(id, LAB_MODEL, "xhigh");
  await turn(lab, id, "one");
  await lab.host.setModel(id, OTHER);
  assert.deepEqual(chosen(lab, id), { model: OTHER, thinking: "high" });
  await turn(lab, id, "two");
  await lab.host.setModel(id, LAB_MODEL);
  assert.deepEqual(chosen(lab, id), { model: LAB_MODEL, thinking: "xhigh" });
  await turn(lab, id, "three");
  // Also when the agent began anew meanwhile, with a model that cannot think that much.
  await lab.host.setModel(id, OTHER);
  await lab.restart(id);
  await turn(lab, id, "four");
  await lab.host.setModel(id, LAB_MODEL);
  await turn(lab, id, "five");
  const [most, less] = ['claude-sonnet-5-5 {"effort":"xhigh"}', "claude-haiku-4-5 16384"];
  assert.deepEqual(asked(lab, id), [most, less, most, less, most]);
});

scenario("model/thinking-from-another-model", {}, async (lab) => {
  const id = await lab.session();
  await lab.host.setModel(id, LAB_MODEL, "high");
  lab.plan(id, [
    { thinking: "Let me see.", calls: [{ name: "bash", input: { command: "echo hi" } }] },
    { thinking: "Good.", text: "It said hi." },
  ]);
  await turn(lab, id, "say hi");
  await lab.host.setModel(id, OTHER);
  await turn(lab, id, "and again?");
  await lab.host.setModel(id, LAB_MODEL);
  await turn(lab, id, "once more?");
  // A provider refuses thinking another model signed; the one that wrote it gets it back.
  const thoughts = lab.requests(id).map((request) => JSON.stringify(request.body.messages).match(/"type":"thinking"/g)?.length ?? 0);
  assert.deepEqual(thoughts, [0, 1, 0, 2]);
  assert.match(JSON.stringify(lab.requests(id)[2]!.body.messages), /It said hi\./, "its words stay");
});

scenario("model/that-does-not-exist", {}, async (lab) => {
  const id = await lab.session();
  const refusal = (model: string) =>
    lab.host.setModel(id, model).then(
      () => "taken",
      (error: Error) => error.message,
    );
  for (const model of ["anthropic/claude-nothing", "nobody/claude-sonnet-5-5", "claude-sonnet-5-5"])
    assert.match(await refusal(model), /not found|provider\/id/, `${model} before it starts`);
  await turn(lab, id, "hello");
  for (const model of ["anthropic/claude-nothing", "nobody/claude-sonnet-5-5"]) assert.match(await refusal(model), /not found/, `${model} while it is there`);
  await turn(lab, id, "still fine?");
  assert.deepEqual(models(lab, id), [LAB_MODEL, LAB_MODEL], "it keeps the one it had");
  await assert.rejects(lab.host.setModel("nowhere", LAB_MODEL));
});

scenario("model/of-gookos-own-conversation", {}, async (lab) => {
  await turn(lab, lab.main, "one");
  await lab.host.setModel(lab.main, OTHER);
  await turn(lab, lab.main, "two");
  await lab.restart(lab.main);
  await turn(lab, lab.main, "three");
  assert.deepEqual(models(lab, lab.main), [LAB_MODEL, OTHER, OTHER]);
});

scenario("model/what-a-turn-used", {}, async (lab) => {
  const id = await lab.session();
  const other = await lab.session("Another");
  assert.equal(lab.store.usageToday().tokens, 0);
  let before = 0;
  const used = async (message: string) => {
    const requests = lab.requests(id).length;
    const asides = lab.api.asides.length;
    await turn(lab, id, message);
    await idle(lab, id);
    const now = lab.store.usageToday();
    const sent = lab.requests(id).slice(requests);
    const beside = lab.api.asides.slice(asides);
    // The stand-in counts four characters a token and says eight for every answer.
    const told = [...sent, ...beside].reduce(
      (sum, { cache }) => sum + Math.ceil(cache.read / 4) + Math.ceil(cache.write / 4) + Math.ceil(cache.fresh / 4) + 8,
      0,
    );
    const added = now.tokens - before;
    before = now.tokens;
    return { requests: sent.length, added, told };
  };
  const one = await used("one");
  assert.ok(one.requests === 1 && Math.abs(one.added - one.told) <= 2, JSON.stringify(one));
  lab.plan(id, [{ calls: [{ name: "bash", input: { command: "echo hi" } }] }, "It said hi."]);
  const two = await used("two");
  assert.ok(two.requests === 2 && Math.abs(two.added - two.told) <= 4, JSON.stringify(two));
  lab.plan(id, [{ status: 529, error: { type: "overloaded_error", message: "mock: busy" } }, "At last."]);
  assert.equal((await used("three")).requests, 2, "a refused answer and the one after it");
  await turn(lab, other, "hello");
  assert.ok(lab.store.usageToday().tokens > before, "every conversation counts");
  assert.ok(lab.store.usageToday().cost > 0);
  assert.equal(lab.store.usageToday(lab.owner).tokens, lab.store.usageToday().tokens, "it is the person's");
  // What is stored already is not counted again by a new start.
  const total = lab.store.usageToday().tokens;
  await lab.restart(id);
  await lab.host.sessionEntryIds(id);
  assert.equal(lab.store.usageToday().tokens, total);
});
