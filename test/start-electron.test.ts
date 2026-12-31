// The checks that start the desktop app (apps/desktop/scripts), run from a Gooko conversation's shell.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { scratch } from "./temp.ts";

test("the app's smoke test run in a conversation does not hand the app that person's home", () => {
  const root = scratch("electron-smoke");
  const live = join(root, "person", ".gooko");
  // The script as it is, beside an app and an Electron that only writes down its environment and ends.
  const app = join(root, "app");
  cpSync("apps/desktop/scripts", join(app, "scripts"), { recursive: true });
  const electron = join(app, "node_modules", "electron");
  const stub = join(electron, "stub");
  const seen = join(root, "env");
  for (const [file, text] of [
    [join(app, "dist", "index.html"), ""],
    [join(app, "dist-electron", "main.cjs"), ""],
    [join(app, "dist-electron", "preload.cjs"), ""],
    [join(electron, "index.js"), `module.exports = ${JSON.stringify(stub)};`],
    [stub, `#!/bin/sh\n/usr/bin/env > '${seen}'\n`],
  ] as const) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text, { mode: 0o755 });
  }

  const conversation = { GOOKO_HOME: live, GOOKO_SHARED_SKILLS_DIR: join(live, "shared", "skills"), PI_CODING_AGENT_DIR: join(live, "pi") };
  const { stderr } = spawnSync(process.execPath, [join(app, "scripts", "electron-smoke.mjs")], {
    env: { ...process.env, ...conversation, PATH: `${join(live, "bin")}:${process.env.PATH}` },
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.match(stderr, /electron exited early/, "it got as far as starting the app");

  const env = readFileSync(seen, "utf8");
  assert.ok(!env.includes(live), `the app was given the person's home:\n${env}`);
  const home = /^HOME=(.+)$/m.exec(env)?.[1] ?? "";
  assert.match(home, /gooko-electron-smoke-/);
  assert.equal(/^GOOKO_HOME=(.+)$/m.exec(env)?.[1], join(home, ".gooko"));
});
