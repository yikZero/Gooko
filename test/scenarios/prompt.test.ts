// What a conversation is told and given where test/e2e/prompt-wire.test.ts does not look: a session without a project,
// and the names a Claude subscription's key gives the tools.
import assert from "node:assert/strict";
import { systemText, toolNames } from "../fixtures/mock-anthropic.ts";
import { scenario } from "./stage.ts";
import { newResults } from "./work.ts";

scenario("prompt/task-session", {}, async (lab) => {
  const id = lab.gooko.createSession({ userId: lab.owner, title: "Compare two things", origin: "owner" });
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "hello" }));
  const [first] = lab.requests(id);
  const system = systemText(first!);
  for (const part of ["LAB-USER-MD", "LAB-MEMORY-TITLE", "LAB-SKILL-DESC own", "LAB-SKILL-DESC shared"]) assert.ok(system.includes(part), `${part} is missing`);
  // Nothing of a project it does not belong to.
  assert.doesNotMatch(system, /LAB-(?:REPO|PROJECT)-|LAB-SKILL-DESC (?:repository|project)/);
  const tools = toolNames(first!);
  assert.ok(tools.includes("bash") && tools.includes("update_task"));
  assert.ok(!tools.some((name) => name.endsWith("_project")), "there is no project to change");
});

// Such a key is Claude Code's: the tools go by its names, and a call by one of them is ours.
scenario("prompt/subscription-key", { apiKey: ["sk", "ant", "oat01", "lab"].join("-") }, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ calls: [{ name: "Bash", input: { command: "echo hi" } }] }, "It said hi."]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "hello" }));
  const [first, second] = lab.requests(id);
  assert.match(first?.headers["anthropic-beta"] ?? "", /oauth/);
  assert.ok(toolNames(first!).includes("Bash") && !toolNames(first!).includes("bash"));
  assert.deepEqual(newResults(second), ["hi\n"]);
  const call = lab.host.history(id, Number.MAX_SAFE_INTEGER, 10).find((entry) => entry.kind === "assistant");
  assert.ok(call?.kind === "assistant" && call.parts.some((part) => part.type === "tool_call" && part.name === "bash"), "the person sees our name for it");
});
