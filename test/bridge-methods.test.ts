import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadSkillsFromDir } from "@earendil-works/pi-coding-agent";
import { connectHost } from "../extensions/host.ts";
import { handleGookoDialog } from "../src/gooko/dialog.ts";
import { gookoHome } from "../src/home.ts";
import { mainOf, personGookoDir } from "../src/people.ts";
import { savePersonSettings } from "../src/settings.ts";
import { BRIDGE_METHODS, type BridgeAudience, bridgeMethod, bridgeTools } from "../src/shared/bridge-methods.ts";
import { Store } from "../src/store.ts";
import { AUDIENCES, inspectBridge, LAUNCH } from "./bridge-tools.ts";

const everyBridgeTool = new Set(AUDIENCES.flatMap(bridgeTools));

/** The names of the tools the bridge registers in a conversation launched with `env`. */
const registered = (env: Record<string, string>): Set<string> => new Set(inspectBridge(env).tools.keys());

test("the bridge registers exactly the tools the table gives each kind of conversation", () => {
  for (const audience of AUDIENCES) {
    const has = [...registered(LAUNCH[audience])].filter((name) => everyBridgeTool.has(name)).sort();
    assert.deepEqual(has, bridgeTools(audience).sort(), audience);
  }
  // What changes the shared setup is not offered to a member at all.
  const member = registered({ ...LAUNCH.main, GOOKO_MAC_APPS: "", GOOKO_MEMBER: "1" });
  for (const [method, spec] of Object.entries(BRIDGE_METHODS)) {
    if ("ownerOnly" in spec) assert.equal(member.has(method), false, method);
  }
});

test("only background runs stop prompt cache warming via cache_warming_decision", () => {
  const runHandlers = inspectBridge(LAUNCH.run).handlers.get("cache_warming_decision") ?? [];
  assert.equal(runHandlers.length, 1);
  assert.deepEqual(runHandlers[0]?.({ type: "cache_warming_decision", action: "warm" }, {}), { action: "stop" });
  for (const audience of ["main", "assistant", "session"] as const) {
    assert.equal(inspectBridge(LAUNCH[audience]).handlers.get("cache_warming_decision") ?? undefined, undefined, audience);
  }
});

test("the server refuses what the table does not give a conversation", async () => {
  const root = mkdtempSync(join(tmpdir(), "gooko-bridge-methods-"));
  try {
    const home = gookoHome({ GOOKO_HOME: root });
    const store = new Store(join(home.root, "app.sqlite"));
    const owner = store.accounts.owner();
    const rows = { main: mainOf(owner.id), assistant: `assistant_${owner.id}_biscuit`, session: "s1", run: "run-1" } as const;
    for (const audience of AUDIENCES) {
      store.upsertConversation({
        id: rows[audience],
        kind: audience,
        cwd: root,
        title: audience,
        userId: owner.id,
        ownerConversation: mainOf(owner.id),
        origin: "owner",
        status: "ready",
      });
    }
    // Whatever a handler needs beyond the gate is missing here, so a call that passes fails some other way.
    const anything: unknown = new Proxy(() => undefined, { get: (_target, key) => (key === "then" ? undefined : anything), apply: () => anything });
    const known: Record<string, unknown> = { home, store };
    const ctx = new Proxy(known, { get: (target, key: string) => (key in target ? target[key] : anything) }) as never;
    const refusal = /is only for |is not allowed in a /;
    for (const [method, spec] of Object.entries(BRIDGE_METHODS)) {
      for (const audience of AUDIENCES) {
        const allowed = (spec.for as readonly BridgeAudience[]).includes(audience);
        const outcome = await handleGookoDialog(ctx, store.conversation(rows[audience])!, method, {}).then(
          () => "answered",
          (error: Error) => (refusal.test(error.message) ? "refused" : "answered"),
        );
        assert.equal(outcome, allowed ? "answered" : "refused", `${method} from ${audience}`);
      }
    }
    await assert.rejects(() => handleGookoDialog(ctx, store.conversation(rows.main)!, "not_a_method", {}), /unknown method/);
    assert.equal(bridgeMethod("toString"), undefined);
    store.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a coding session reads the notes waiting for it with its person's next message", async () => {
  const root = mkdtempSync(join(tmpdir(), "gooko-session-notes-"));
  try {
    const home = gookoHome({ GOOKO_HOME: root });
    const store = new Store(join(home.root, "app.sqlite"));
    const owner = store.accounts.owner();
    store.upsertConversation({ id: "s1", kind: "session", cwd: root, title: "s1", userId: owner.id, ownerConversation: mainOf(owner.id), status: "ready" });
    // What note_project leaves for the project's other sessions under way.
    store.addNote("s1", "A project note was added (/Users/me/notes.md): - 2026-12-15 The API mock needs port 4010 free.", "Project note");
    const row = store.conversation("s1")!;
    connectHost({
      ask: async (method, payload) => (method === "notes" ? handleGookoDialog({ home, store } as never, row, method, payload) : null),
      log: () => undefined,
    });
    const ctx = {
      cwd: root,
      sessionManager: { getBranch: () => [], getEntries: () => [], getSessionFile: () => undefined },
      getContextUsage: () => undefined,
    };
    const turn = async (event: Record<string, unknown>) => {
      const messages: { customType: string; content: string; details?: { noteIds?: number[] } }[] = [];
      for (const handler of inspectBridge(LAUNCH.session).handlers.get("before_agent_start") ?? []) {
        const result = (await handler({ systemPromptOptions: { skills: [], contextFiles: [], sections: {} }, ...event }, ctx)) as
          | { message?: (typeof messages)[number] }
          | undefined;
        if (result?.message) messages.push(result.message);
      }
      return messages.filter((message) => message.customType === "gooko-notes");
    };
    // Not on a turn Gooko starts; on the person's next message.
    assert.deepEqual(await turn({ messageType: "custom", message: { customType: "gooko-job" } }), []);
    const [handed, ...more] = await turn({ messageType: "user", prompt: "Carry on" });
    assert.equal(more.length, 0);
    assert.match(handed!.content, /The API mock needs port 4010 free\./);
    assert.equal(handed!.details?.noteIds?.length, 1);
    // Claimed for that message: the next one does not carry it again.
    assert.deepEqual(await turn({ messageType: "user", prompt: "And then" }), []);
    store.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a skill turned off while a conversation runs is gone from its next turn, in every kind of conversation", async () => {
  const root = mkdtempSync(join(tmpdir(), "gooko-skill-switch-"));
  try {
    const home = gookoHome({ GOOKO_HOME: root });
    const store = new Store(join(home.root, "app.sqlite"));
    const owner = store.accounts.owner();
    const ownSkills = join(personGookoDir(home, owner.id), "skills");
    for (const name of ["release-notes", "brief"]) {
      mkdirSync(join(ownSkills, name), { recursive: true });
      writeFileSync(join(ownSkills, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${name}\n---\nDo it.\n`);
    }
    const rows = { main: mainOf(owner.id), assistant: `assistant_${owner.id}_biscuit`, session: "s1", run: "run-1" } as const;
    for (const audience of AUDIENCES) {
      store.upsertConversation({
        id: rows[audience],
        kind: audience,
        cwd: root,
        title: audience,
        userId: owner.id,
        ownerConversation: mainOf(owner.id),
        origin: "owner",
        status: "ready",
      });
    }
    // The launch environment stays for the life of the Pi child.
    process.env.GOOKO_ASSISTANT_SKILLS_DIR = ownSkills;
    for (const audience of AUDIENCES) {
      const row = store.conversation(rows[audience])!;
      const server = { home, store, assistants: () => [], activeRuns: new Map() } as never;
      connectHost({
        ask: async (method, payload) => (method === "context" ? handleGookoDialog(server, row, method, payload) : null),
        log: () => undefined,
      });
      const ctx = {
        cwd: root,
        sessionManager: { getBranch: () => [], getEntries: () => [], getSessionFile: () => undefined },
        getContextUsage: () => undefined,
      };
      // One Pi child, started once with the person's skills folder (`--skill`) as Gooko launches it; each turn starts
      // from what Pi loaded then.
      const handlers = inspectBridge({ ...LAUNCH[audience], GOOKO_ASSISTANT_SKILLS_DIR: ownSkills }).handlers.get("before_agent_start") ?? [];
      const loadedAtStart = loadSkillsFromDir({ dir: ownSkills, source: "path" }).skills;
      const turn = async () => {
        const options = { skills: [...loadedAtStart], contextFiles: [], sections: {}, selectedTools: [] };
        for (const handler of handlers) await handler({ systemPromptOptions: options, messageType: "user", prompt: "Go on" }, ctx);
        return options.skills.map((skill: { name: string }) => skill.name).sort();
      };
      savePersonSettings(home, owner.id, { disabledSkills: [] });
      assert.deepEqual(await turn(), ["brief", "release-notes"], audience);
      savePersonSettings(home, owner.id, { disabledSkills: ["assistant:release-notes"] });
      assert.deepEqual(await turn(), ["brief"], audience);
      savePersonSettings(home, owner.id, { disabledSkills: [] });
      assert.deepEqual(await turn(), ["brief", "release-notes"], audience);
    }
    store.close();
  } finally {
    delete process.env.GOOKO_ASSISTANT_SKILLS_DIR;
    rmSync(root, { recursive: true, force: true });
  }
});
