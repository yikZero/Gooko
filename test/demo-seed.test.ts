import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { startModel } from "../scripts/demo/model.ts";
import { demoPlaces, seedDemo } from "../scripts/demo/seed.ts";
import { type DemoLanguage, story } from "../scripts/demo/story.ts";
import { listAssistants } from "../src/assistant.ts";
import { projectEntries } from "../src/entry-projection-batch.ts";
import { assistantMemory } from "../src/gooko/assistant-profile.ts";
import { gookoHome } from "../src/home.ts";
import { mainOf } from "../src/people.ts";
import { loadProjects } from "../src/projects.ts";
import { hasEnded } from "../src/routines/scheduler.ts";
import { listSkills } from "../src/skills.ts";
import { Store } from "../src/store.ts";

const temps: string[] = [];

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("demo seed", () => {
  for (const language of ["en", "zh-CN"] as const satisfies readonly DemoLanguage[]) {
    it(`seeds 0.8.0 usage, multi-assistant schedules, memories, quotes, and skills cleanly (${language})`, async () => {
      const root = mkdtempSync(join(tmpdir(), `gooko-demo-test-${language}-`));
      temps.push(root);
      const told = story(language);
      const { token } = await seedDemo(root, told, language, "http://127.0.0.1:1");
      assert.ok(token.length > 0);

      const places = demoPlaces(root);
      const home = gookoHome({ GOOKO_HOME: places.home });
      const store = new Store(join(home.root, "server", "app.sqlite"));
      try {
        const owner = store.accounts.owner();
        const partner = store.accounts.listUsers().find((u) => u.id !== owner.id);
        assert.ok(partner, "partner member must be seeded");

        // Usage: non-zero tokens and estimated cost across all 7 days for both people.
        const ownerRecent = store.usageRecent(7, owner.id);
        const partnerRecent = store.usageRecent(7, partner.id);
        assert.equal(ownerRecent.length, 7);
        assert.ok(
          ownerRecent.every((d) => d.tokens > 0 && d.cost > 0),
          "owner should have 7 days of tokens and cost",
        );
        assert.ok(
          partnerRecent.every((d) => d.tokens > 0 && d.cost > 0),
          "partner should have 7 days of tokens and cost",
        );
        assert.ok(store.usageToday(owner.id).tokens > 0 && store.usageToday(owner.id).cost > 0);

        // Assistants: each has memory topic files and dated notes citing real existing seqs.
        const assistants = listAssistants(home).filter((a) => a.userId === owner.id);
        assert.equal(assistants.length, told.assistants.length);
        const mainId = mainOf(owner.id);
        for (const convId of [mainId, ...assistants.map((a) => a.conversationId)]) {
          const mem = assistantMemory({ store }, convId);
          assert.ok(mem.files.length > 0, `${convId} should have memory topic files`);
          assert.ok(mem.notes.length > 0, `${convId} should have dated conversation notes`);
          const maxSeq = store.lastSeq(convId);
          for (const note of mem.notes) {
            assert.ok(note.day, `${convId} note should carry a date`);
            assert.ok(note.seq && note.seq >= 1 && note.seq <= maxSeq, `${convId} note seq ${note.seq} must point to a real entry (1..${maxSeq})`);
          }
        }

        // Schedules: span multiple assistants, include active/paused/ended, and carry 30-day history with one recovered hiccup.
        const schedules = store.listSchedules().filter((s) => s.userId === owner.id);
        const distinctOwners = new Set(schedules.map((s) => s.assistant ?? ""));
        assert.ok(distinctOwners.size >= 3, "schedules should belong to multiple assistants");
        assert.ok(
          schedules.some((s) => s.enabled && !hasEnded(s)),
          "should have active schedules",
        );
        assert.ok(
          schedules.some((s) => !s.enabled && !hasEnded(s)),
          "should have a paused schedule",
        );
        assert.ok(
          schedules.some((s) => hasEnded(s)),
          "should have an ended one-time schedule",
        );
        assert.ok(
          schedules.some((s) => s.kind === "once" && s.enabled),
          "should have an upcoming one-time schedule",
        );
        const history = store.scheduleHistory(owner.id, Date.now() - 30 * 24 * 60 * 60 * 1000);
        assert.ok(history.length >= 20, `expected 30-day run history, got ${history.length}`);
        assert.ok(
          history.some((run) => run.amiss),
          "30-day history should include a recovered error run",
        );

        // Projection: quoted user message resolves with a valid quote seq, and replies expose thinking + tool durations.
        const mainEntries = store.entriesAfter(mainId, 0);
        const projectedMain = projectEntries(home, store, mainId, mainEntries);
        const quoted = projectedMain.find((item) => item.kind === "user" && item.quote);
        assert.ok(quoted && quoted.kind === "user" && quoted.quote?.seq, "main conversation should contain a projected quoted reply");

        const safariEntries = store.entriesAfter("fix-safari-export-3f9a1c", 0);
        const projectedSafari = projectEntries(home, store, "fix-safari-export-3f9a1c", safariEntries);
        assert.ok(
          projectedSafari.some((item) => item.kind === "assistant" && item.parts.some((p) => p.type === "thinking")),
          "coding session should project thinking steps",
        );

        // Skills: shared, assistant, and project scopes all load cleanly.
        const projects = loadProjects(home);
        const mainDir = join(home.root, "users", owner.id, "gooko");
        const skills = listSkills(home, mainDir, projects, []);
        const scopes = new Set(skills.map((s) => s.scope));
        assert.ok(scopes.has("shared") && scopes.has("assistant") && scopes.has("project"), `expected all custom skill scopes, got ${[...scopes].join(", ")}`);
      } finally {
        store.close();
      }
    });
  }

  it("answers follow-up messages from the stand-in model in the demo's chosen language", async () => {
    const enStory = story("en");
    const port = 48_900 + Math.floor(Math.random() * 500);
    const url = await startModel(enStory, undefined, port);
    const response = await fetch(`${url}/v1/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "claude-sonnet-5-5", messages: [{ role: "user", content: "hi" }] }),
    });
    assert.equal(response.status, 200);
    const sse = await response.text();
    const text = sse
      .split("\n")
      .filter((line) => line.startsWith("data: "))
      .map((line) => JSON.parse(line.slice(6)) as { type?: string; delta?: { type?: string; text?: string } })
      .filter((ev) => ev.type === "content_block_delta" && ev.delta?.type === "text_delta")
      .map((ev) => ev.delta?.text ?? "")
      .join("");
    assert.equal(text, enStory.canned);
  });
});
