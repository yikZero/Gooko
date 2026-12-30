import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";

/** The variables of Gooko and Pi left in a process that loads `module`, started with `env`. */
function left(module: string, env: Record<string, string>): string[] {
  const code = `await import(${JSON.stringify(new URL(module, import.meta.url).href)}); console.log(JSON.stringify(Object.keys(process.env)));`;
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8", env: { PATH: process.env.PATH, ...env } });
  return (JSON.parse(out) as string[]).filter((name) => /^(GOOKO|PI)_/.test(name)).sort();
}

test("tests run from a conversation's shell do not see its variables, and see those meant for them", () => {
  const conversation = {
    GOOKO_HOME: "/Users/me/.gooko",
    GOOKO_KIND: "session",
    GOOKO_SHARED_SKILLS_DIR: "/Users/me/.gooko/shared/skills",
    GOOKO_SOMETHING_NEW: "1",
    PI_CODING_AGENT_DIR: "/Users/me/.gooko/pi",
  };
  const meant = {
    GOOKO_CHECKS_VERBOSE: "1",
    GOOKO_HAS_TURN: "1",
    GOOKO_PROMPT_WIRE: "/tmp/wire",
    GOOKO_TEST_BROWSER: "/bin/chrome",
    GOOKO_UPDATE_FIXTURES: "1",
  };
  // Before a whole run, and in one file run by itself.
  for (const module of ["./clean-env.mjs", "./temp.ts"]) assert.deepEqual(left(module, { ...conversation, ...meant }), Object.keys(meant), module);
});
