// Real Pi E2E test for tool execution and gooko-bridge integration using the zero-quota scripted provider.
// Verifies that a real agent invokes a real tool (`bash`), persists toolCall + toolResult + final assistant
// message in its store, and projects every entry accurately into Gooko's SQLite store.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ConversationHost } from "../../src/conversations.ts";
import { ensurePersonPiDir } from "../../src/gooko/person.ts";
import { gookoHome, prepareHome } from "../../src/home.ts";
import { Store } from "../../src/store.ts";
import { TurnLog } from "../turn-reader.ts";
import { idle } from "./harness.ts";

const SCRIPTED_EXT = fileURLToPath(new URL("../fixtures/scripted-provider-ext.ts", import.meta.url));

test("real Pi E2E tool loop: executes real bash tool, projects toolCall + toolResult + final assistant reply", { timeout: 60_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "gooko-e2e-tool-"));
  const home = gookoHome({ GOOKO_HOME: root });
  prepareHome(home);
  const store = new Store(join(root, "app.sqlite"));
  const repo = join(root, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);

  const host = new ConversationHost(home, store, { model: "gooko-scripted/default", stopTimeoutMs: 5_000 });
  host.setHooks({
    launch: async () => ({
      agent: { extensions: [SCRIPTED_EXT] },
      appendSystemPrompt: "Scripted E2E tool test.",
    }),
  });

  const conv = "e2e-tool-conv";
  const owner = store.accounts.owner().id;
  ensurePersonPiDir(home, owner);
  host.create(conv, "session", repo, "E2E Tool", owner);

  const log = new TurnLog();
  log.take(host.snapshot(conv));
  const unwatch = host.watchConversation(conv, (frame) => log.take(frame));

  try {
    const ack = await host.command("tool-k1", conv, {
      type: "prompt",
      message: "Run check [TOOL:bash:echo GOOKO_REAL_PI_TOOL_OK]",
    });
    assert.deepEqual(ack, { t: "ack", key: "tool-k1", status: "accepted", disposition: "started" });
    await idle(host, conv);

    const entries = store.entries(conv, 100);
    const roles = entries.map((row) => (row.entry as { message?: { role?: string } }).message?.role);
    assert.ok(roles.includes("user"), `missing user entry: ${roles.join(",")}`);
    assert.ok(roles.includes("toolResult"), `missing toolResult entry: ${roles.join(",")}`);
    assert.equal(roles.at(-1), "assistant");

    const serialized = JSON.stringify(entries.map((r) => r.entry));
    assert.ok(serialized.includes("GOOKO_REAL_PI_TOOL_OK"), "real bash stdout missing from projected toolResult");
    assert.ok(serialized.includes("tool-done"), "post-tool assistant summary missing");
    assert.ok(
      log.nows.some(({ is }) => is === "working"),
      "an app was not told that the tool runs",
    );
    assert.equal(log.of("over").length, 1);

    const piIds = await host.sessionEntryIds(conv);
    assert.deepEqual(
      entries.map((r) => r.entryId),
      piIds,
    );
  } finally {
    unwatch();
    await host.drainAll(5_000);
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
