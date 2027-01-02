// A skill Pi leaves out because its SKILL.md cannot be read: the conversation that would have it is told which file and
// why with its first turn (extensions/skill-precedence.ts), instead of searching the disk for a skill it was told to use.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { connectHost } from "../extensions/host.ts";
import { type SkillDirs, unreadSkills } from "../extensions/skill-precedence.ts";
import { inspectBridge, LAUNCH } from "./bridge-tools.ts";
import { scratch } from "./helpers.ts";

const SECTION = "gooko-unread-skills";
/** A colon in a value without quotes: what an agent writes by hand, and YAML does not take. */
const BROKEN = "---\nname: sim\ndescription: Get a simulator: one per task\n---\nBoot it.\n";
const GOOD = '---\nname: sim\ndescription: "Get a simulator: one per task"\n---\nBoot it.\n';

const put = (file: string, text: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
};

test("a session hears with its first turn of a project skill that cannot be read, and no more of it once it can", async () => {
  const root = scratch("unread-skill");
  const file = put(join(root, "project", "sim", "SKILL.md"), BROKEN);
  const other = put(join(root, "lib", ".agents", "skills", "lint", "SKILL.md"), "---\nname: lint\n---\nLint.\n");
  connectHost({
    ask: async (method) => (method === "context" ? { disabledSkillPaths: [], workspace: { skillDirs: [dirname(dirname(other))] } } : null),
    log: () => undefined,
  });
  const given = { GOOKO_PROJECT_SKILLS_DIR: join(root, "project"), GOOKO_ASSISTANT_SKILLS_DIR: join(root, "own") };
  const handlers = inspectBridge({ ...LAUNCH.session, ...given }).handlers.get("before_agent_start") ?? [];
  const ctx = {
    cwd: join(root, "app"),
    sessionManager: { getBranch: () => [], getEntries: () => [], getSessionFile: () => undefined },
    getContextUsage: () => undefined,
  };
  const turn = async () => {
    const options = { skills: [] as { name: string }[], contextFiles: [], sections: {} as Record<string, string>, selectedTools: [] };
    Object.assign(process.env, given);
    try {
      for (const handler of handlers) await handler({ systemPromptOptions: options, messageType: "user", prompt: "Go on" }, ctx);
    } finally {
      for (const key of Object.keys(given)) delete process.env[key];
    }
    return { skills: options.skills.map((skill) => skill.name), told: options.sections[SECTION], sections: Object.keys(options.sections) };
  };
  const first = await turn();
  assert.ok(!first.skills.includes("sim"));
  const [lint, sim] = first.told!.split("\n").slice(-2);
  assert.ok(sim!.includes(file) && /Nested mappings .*description: Get a simulator: one per task/.test(sim!), sim);
  assert.ok(lint!.includes(other) && /description is required/.test(lint!), "one of another worktree too");
  put(file, GOOD);
  put(other, "---\nname: lint\ndescription: Lint\n---\nLint.\n");
  const fixed = await turn();
  assert.deepEqual([fixed.skills.includes("sim"), fixed.sections.includes(SECTION)], [true, false], "not a word when all can be read");
});

test("only a skill the conversation would use is told of: not one turned off, nor one that a nearer skill takes the place of", () => {
  const root = scratch("unread-skill-layers");
  const dirs: SkillDirs = { cwd: join(root, "repo"), project: join(root, "project"), own: join(root, "own"), shared: join(root, "shared") };
  const at = (layer: string, name = "sim") => join(root, layer, name, "SKILL.md");
  const told = (off: string[] = []) => unreadSkills(dirs, [], new Set(off))?.match(/\/\S+SKILL\.md/g);
  assert.equal(told(), undefined);
  put(at("shared"), BROKEN);
  assert.deepEqual(told(), [at("shared")]);
  assert.equal(told([at("shared")]), undefined);
  put(at("own"), GOOD);
  assert.equal(told(), undefined, "the person's own is used");
  assert.deepEqual(told([at("own")]), [at("shared")]);
  // The nearest is the broken one: the next of its name is used without a word, so that is told.
  put(at("repo/.agents/skills"), BROKEN);
  assert.deepEqual(told(), [at("repo/.agents/skills")]);
  // One that is hidden from the model gives way to the next of its name.
  put(at("repo/.agents/skills"), GOOD.replace("---\nBoot", "disable-model-invocation: true\n---\nBoot"));
  put(at("project"), BROKEN);
  assert.deepEqual(told(), [at("project")]);
  assert.equal(unreadSkills({ cwd: dirs.cwd }, [], new Set()), undefined, "a subagent has no skills");
  rmSync(at("project"));
  // The same folder by two ways is one skill.
  put(at("repo/.agents/skills"), BROKEN);
  mkdirSync(join(root, "repo", ".claude", "skills"), { recursive: true });
  symlinkSync(dirname(at("repo/.agents/skills")), join(root, "repo", ".claude", "skills", "sim"));
  // Pi only warns of this one, and reads it.
  put(at("own", "odd"), "---\nname: Odd_Name\ndescription: Odd\n---\nDo it.\n");
  assert.deepEqual(told(), [at("repo/.agents/skills")]);
});
