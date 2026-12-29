import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { scratch } from "./helpers.ts";

test("asking for help or mistyping a command leaves the server's data alone", () => {
  const root = join(scratch("cli-help"), "home");
  for (const [command, status] of [
    ["--help", 0],
    ["memebrs", 1],
  ] as const) {
    const said = spawnSync(process.execPath, ["src/cli.ts", command], { env: { ...process.env, GOOKO_HOME: root }, encoding: "utf8" });
    assert.equal(said.status, status, said.stderr);
    assert.match(said.stderr, /^usage: /);
    assert.equal(existsSync(root), false);
  }
});
