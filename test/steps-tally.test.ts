// Several steps as one line: the cases of test/fixtures/steps-line.json, which every app has to word alike. One number on
// the phone and another here would make both doubtful. What a step counts as comes from the server.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { labelText, runRiskText } from "../apps/desktop/src/components/stepWords.ts";
import type { Translate } from "../apps/desktop/src/i18n.ts";
import { formatMessage } from "../apps/desktop/src/i18nFormat.ts";
import en from "../apps/desktop/src/locales/en.json" with { type: "json" };
import zh from "../apps/desktop/src/locales/zh-CN.json" with { type: "json" };
import { tallyWords } from "../apps/desktop/src/stepsTally.ts";
import type { ToolStep } from "../apps/desktop/src/turnWork.ts";
import { type StepKind, type StepPlace, stepCounted } from "../src/shared/step-kind.ts";

interface Case {
  readonly about: string;
  readonly calls: readonly {
    readonly step: ToolStep["label"];
    readonly args: unknown;
    readonly failed?: boolean;
    /** What the server says it counts as, and the file. */
    readonly kind?: StepKind;
    readonly file?: string;
  }[];
  readonly zh: string;
  /** Not where a step's own words stand there: the iPhone has those in the present in English. */
  readonly en?: string;
  readonly risks?: { readonly zh: string; readonly en: string };
}
const { place, cases }: { place: StepPlace; cases: Case[] } = JSON.parse(readFileSync(new URL("fixtures/steps-line.json", import.meta.url), "utf8"));

describe("several steps as one line", () => {
  for (const { about, calls, risks, ...said } of cases) {
    it(about, () => {
      for (const { step, args, kind, file } of calls)
        assert.deepEqual(stepCounted(step, args, place), { ...(kind ? { kind } : {}), ...(file ? { file } : {}) });
      const steps = calls.map(
        ({ step, args, failed, kind, file }, i): ToolStep => ({
          kind: "tool",
          key: `c${i}`,
          id: `c${i}`,
          name: "tool",
          args,
          label: step,
          ...(kind ? { counts: kind } : {}),
          ...(file ? { file } : {}),
          status: failed ? "error" : "success",
        }),
      );
      const labels = steps.map((step) => step.label);
      for (const [language, table] of Object.entries({ zh, en }) as ["zh" | "en", Record<string, string>][]) {
        const t = ((key: string, params?: Record<string, string | number>) => formatMessage(table, en, key, params)) as Translate;
        const tally = tallyWords(t, steps);
        if (said[language] !== undefined)
          assert.equal(tally ?? `${labelText(t, labels[0]!)} ${t("chat.step.ofSteps", { count: steps.length })}`, said[language]);
        assert.equal(runRiskText(t, labels, tally === undefined ? labels[0] : undefined), risks?.[language] ?? "");
      }
    });
  }
});
