import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { labelText, notedRiskText, riskText, type StepNames, stepKey, stepNamesOf, stepTarget, stepText } from "../apps/desktop/src/components/stepWords.ts";
import en from "../apps/desktop/src/locales/en.json" with { type: "json" };
import zh from "../apps/desktop/src/locales/zh-CN.json" with { type: "json" };
import { describeToolStep, type StepVerb, type ToolStep, toolStepOf } from "../src/shared/tool-step.ts";
import { translator } from "./helpers.ts";

type T = Parameters<typeof stepText>[0];
/** `risks`: all the command does, in its details. `beside`: what of it stands on its own line. */
type Said = { zh: string; en: string };
const NOTHING: Said = { zh: "", en: "" };
const say = (words: Record<string, string>): T => translator(words) as T;
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

// The same words the iOS app says (ToolStepLabelTests.swift): one verb, a running and a done form.
const words = JSON.parse(read("./fixtures/step-words.json")) as Record<string, { running: string; done: string }>;
// Tool calls with the label the server sends for each (`step`) and the rows it makes, in both languages; the iOS app
// words the same labels in Chinese.
const rows = JSON.parse(read("./fixtures/tool-words.json")) as {
  names: StepNames;
  cases: { name: string; args: unknown; step: ToolStep; zh: [string, string]; en: [string, string]; risks?: Said; beside?: Said }[];
};

describe("a tool step's wording", () => {
  it("is in progress while the step runs and done once it finished", () => {
    assert.equal(stepKey("run", true), "chat.step.running.run");
    assert.equal(stepKey("run", false), "chat.step.done.run");
    assert.equal(stepText(say(zh), "run", "./build-a.sh", true), "正在运行 ./build-a.sh");
    assert.equal(stepText(say(zh), "run", "./build-a.sh"), "运行 ./build-a.sh");
    assert.equal(stepText(say(en), "run", "./build-a.sh", true), "Running ./build-a.sh");
    assert.equal(stepText(say(en), "run", "./build-a.sh"), "Ran ./build-a.sh");
  });

  it("says a verb of another version's server as any other tool's, not as a bare key", () => {
    assert.equal(stepText(say(en), "archiveSession" as StepVerb, "Fix login"), stepText(say(en), "tool", "Fix login"));
  });

  it("has both forms of every verb in both languages, the Chinese ones as the iOS app has them", () => {
    for (const [verb, { running, done }] of Object.entries(words)) {
      const keys = [stepKey(verb as Exclude<StepVerb, "say">, true), stepKey(verb as Exclude<StepVerb, "say">, false)] as const;
      assert.equal(zh[keys[0]], running, verb);
      assert.equal(zh[keys[1]], done, verb);
      assert.notEqual((en as Record<string, string>)[keys[0]], (en as Record<string, string>)[keys[1]], verb);
      if (verb !== "ask") assert.equal(running, `正在${done}`, verb);
    }
    const worded = Object.keys(zh).filter((key) => key.startsWith("chat.step.done.")).length;
    assert.equal(worded, Object.keys(words).length);
  });

  for (const { name, args, step, zh: zhRows, en: enRows, risks = NOTHING, beside = NOTHING } of rows.cases) {
    it(`${name} ${JSON.stringify(args).slice(0, 50)}`, () => {
      // The label in the fixture is the one the server sends: the iOS app makes its rows from it.
      assert.deepEqual(step, toolStepOf(name, args));
      const label = step;
      assert.deepEqual([labelText(say(zh), label, true, rows.names), labelText(say(zh), label, false, rows.names)], zhRows);
      assert.deepEqual([labelText(say(en), label, true, rows.names), labelText(say(en), label, false, rows.names)], enRows);
      assert.deepEqual({ zh: riskText(say(zh), label), en: riskText(say(en), label) }, risks);
      assert.deepEqual({ zh: notedRiskText(say(zh), label), en: notedRiskText(say(en), label) }, beside);
    });
  }

  it("says on the step's own line what reaches others, and that a process ended only in its details", () => {
    const label = { verb: "say", target: "Start over", risks: ["kill", "push"] } as const;
    assert.equal(notedRiskText(say(en), label), "Pushes code");
    assert.equal(notedRiskText(say(zh), { ...label, risks: ["kill"] }), "");
    assert.equal(riskText(say(zh), label), "含结束进程、推送代码");
    // A newer server knows another.
    assert.equal(riskText(say(en), { ...label, risks: ["network" as "push"] }), "");
  });

  it("keeps a described command's own words", () => {
    assert.equal(labelText(say(zh), { verb: "say", target: "Build the app" }, true), "Build the app");
  });

  it("says a name for an id the app knows, the id otherwise, and cuts a long target", () => {
    const names = stepNamesOf(
      [
        { id: "main", title: "Gooko" },
        { id: "s_1", title: "Fix login flow" },
      ],
      [{ id: "biscuit", name: "Biscuit" }],
      [{ id: "p_1", title: "Gooko app" }],
    );
    const target = (name: string, args: unknown, known: StepNames = names) => stepTarget(say(zh), describeToolStep(name, args), known);
    assert.equal(target("send_to_task", { id: "s_1" }), "「Fix login flow」");
    assert.equal(target("send_to_task", { id: "s_1" }, {}), "「s_1」");
    assert.equal(target("send_to_task", { id: "s_2" }), "「s_2」");
    assert.equal(target("send_to_assistant", { id: "main" }), "「Gooko」");
    assert.equal(target("send_to_assistant", { id: "biscuit" }), "「Biscuit」");
    assert.equal(target("get_project", { id: "p_1" }), "Gooko app");
    assert.equal(target("run_schedule", { id: "daily" }), "「daily」");
    assert.equal(target("run_schedule", { id: "daily" }, { routine: { daily: "每日巡检" } }), "「每日巡检」");
    assert.equal(stepTarget(say(en), describeToolStep("send_to_task", { id: "s_1" }), names), "“Fix login flow”");
    const long = target("create_task", { title: "x".repeat(80) });
    assert.equal(long, `「${"x".repeat(59)}…」`);
    assert.ok(target("bash", { command: `./run.sh ${"a".repeat(80)}` }).length <= 60);
  });

  it("leaves ids, timestamps and mentions out of a target", () => {
    const row = (name: string, args: unknown) => labelText(say(zh), toolStepOf(name, args));
    assert.equal(row("mcp__slack__slack_search_public", { query: "C02S1CW96MQ" }), "用 Slack 搜索");
    assert.equal(
      row("mcp__slack__slack_search_public", { query: "deploy <@U012ABCDEF> after:2026-08-01 1767183200" }),
      "用 Slack 搜索「deploy after:2026-08-01」",
    );
    assert.equal(row("mcp__example__item_info", {}), "调用 Example：item info");
    assert.equal(row("mcp__github__listPullRequests", { repo: "x" }), "调用 Github：listPullRequests");
    assert.equal(row("mcp__slack__slack", {}), "调用 Slack：slack");
  });
});
