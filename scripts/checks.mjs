// `pnpm check`, `pnpm test` and `pnpm verify`: runs their steps and says one line for each that passes. Of one that fails
// it says, after the others, what failed, and where the whole output is. A full run prints some 3,000 lines, errors its
// tests cause on purpose among them, and what matters was lost in there.
//   node scripts/checks.mjs check | test | verify [--verbose]
// --verbose, and GitHub Actions, where a log is read afterwards: all of the output as it comes.
import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { othersTurn } from "./turn.mjs";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const VERBOSE = "GOOKO_CHECKS_VERBOSE";

const CHECK = [
  { name: "types", command: "tsc --noEmit" },
  { name: "desktop types", command: "pnpm --silent --filter @gooko/desktop check" },
  { name: "biome", command: "biome check --error-on-warnings ." },
  { name: "guard", command: "node scripts/guard.mjs" },
  { name: "migrations", command: "node scripts/guard-migrations.mjs" },
  { name: "i18n", command: "node scripts/i18n.mjs check" },
  { name: "knip", command: "knip" },
  { name: "prompts", command: "node scripts/prompt-audit.mjs --strict" },
];
const TEST = [
  {
    name: "unit tests",
    command:
      "node scripts/turn.mjs node --import ./test/write-results.mjs --import ./test/clean-env.mjs --import ./test/person-git.mjs --test --test-timeout=60000 --test-force-exit test/*.test.ts",
  },
];
const COMMANDS = { check: CHECK, test: TEST, verify: [...CHECK, ...TEST] };

/** The most of a failure that is printed: more of it is in the log. */
const MAX_LINES = 150;
/** Said apart from the failure itself, and needed to look into it. */
const CLUES = /PBT_REPLAY=|--replay tpbt|^Files of the failed test/;

/** What ended a process: from the place in the code to Node's version, the way Node prints an error nobody caught. */
function crashes(lines) {
  return lines.flatMap((line, end) => {
    if (!/^Node\.js v\d/.test(line)) return [];
    const start = lines.findLastIndex((one, at) => at < end && /^(?:file:|node:|\/)\S*:\d+$/.test(one));
    return start >= 0 && end - start < 60 ? lines.slice(start, end) : [];
  });
}

/** What `output` says about why it failed. */
export function essence(output) {
  const lines = output.trimEnd().split("\n");
  // Node's test runner tells every failure again at its end.
  const failing = lines.findLastIndex((line) => line.startsWith("✖ failing tests:"));
  const cut = (part) => (part.length > MAX_LINES ? [`(${part.length - MAX_LINES} lines before)`, ...part.slice(-MAX_LINES)] : part);
  if (failing >= 0) {
    const told = lines.slice(failing);
    // From the start: the first failure is often what the others come from.
    const shown = told.length > MAX_LINES ? [...told.slice(0, MAX_LINES), `(${told.length - MAX_LINES} more lines)`] : told;
    const before = lines.slice(0, failing);
    // A file that ends before its tests is only "test failed" there.
    const ended = told.some((line) => line.trim() === "'test failed'") ? cut(crashes(before)) : [];
    return [...before.filter((line) => CLUES.test(line)), ...ended, ...shown].join("\n");
  }
  // xcodebuild tells them where they happen, among thousands of lines.
  if (/\*\* (?:TEST|BUILD|TEST BUILD) FAILED \*\*/.test(output)) {
    return cut([...new Set(lines.filter((line) => /\berror: |^[✘↳]|FAILED \*\*/.test(line)))]).join("\n");
  }
  return cut(lines).join("\n");
}

/** How many tests passed, where Node's test runner counted them. */
function counted(output) {
  // At the end: a test may have printed a run of its own.
  const count = (what) => Number([...output.matchAll(new RegExp(`^ℹ ${what} (\\d+)$`, "gm"))].at(-1)?.[1] ?? 0);
  const skipped = count("skipped");
  return count("pass") ? `${count("pass")} passed${skipped ? `, ${skipped} skipped` : ""}, ` : "";
}

/**
 * Runs `steps` one after the other, also after one failed, and says how each went; whether all passed. `verbose` for
 * these and for the commands they run that are steps of this file themselves.
 */
export function runSteps(steps, { verbose = false, say = console.log } = {}) {
  const loud = verbose || Boolean(process.env[VERBOSE]) || Boolean(process.env.GITHUB_ACTIONS);
  const env = { ...process.env, PATH: `${join(ROOT, "node_modules", ".bin")}${delimiter}${process.env.PATH}`, ...(loud ? { [VERBOSE]: "1" } : {}) };
  const logs = loud ? undefined : mkdtempSync(join(tmpdir(), "gooko-checks-"));
  const lines = [];
  const failures = [];
  // The step that waits says so only in its log.
  if (!loud && othersTurn()) say("Another task on this Mac runs its tests or an iOS build: the tests here wait for it (scripts/turn.mjs).");
  for (const [index, { name, command }] of steps.entries()) {
    const started = Date.now();
    const log = logs && join(logs, `${index + 1}.log`);
    const fd = log ? openSync(log, "w") : undefined;
    if (loud) say(`\n==> ${command}`);
    else if (process.stdout.isTTY) process.stdout.write(`… ${name}`);
    const result = spawnSync(command, { cwd: ROOT, shell: true, env, stdio: fd === undefined ? "inherit" : ["ignore", fd, fd] });
    if (fd !== undefined) closeSync(fd);
    if (!loud && process.stdout.isTTY) process.stdout.write("\r\x1b[K");
    const output = log ? readFileSync(log, "utf8") : "";
    const seconds = Math.round((Date.now() - started) / 1000);
    const passed = result.status === 0;
    const line = passed ? `✓ ${name} (${counted(output)}${seconds}s)` : `✗ ${name} (${result.signal ?? `exit ${result.status}`}, ${seconds}s)`;
    if (!passed) failures.push({ name, command, log, output });
    lines.push(line);
    if (!loud) say(line);
  }
  if (loud) say(`\n${lines.join("\n")}`);
  else for (const { name, command, log, output } of failures) say(`\n✗ ${name}: ${command}\n${essence(output)}\nAll of it: ${log}`);
  if (logs && failures.length === 0) rmSync(logs, { recursive: true, force: true });
  return failures.length === 0;
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({ options: { verbose: { type: "boolean", default: false } }, allowPositionals: true });
  const steps = positionals.length === 1 ? COMMANDS[positionals[0]] : undefined;
  if (!steps) {
    console.error("usage: pnpm check | test | verify [--verbose]   (one test file: node --test test/<name>.test.ts)");
    process.exit(2);
  }
  process.exitCode = runSteps(steps, values) ? 0 : 1;
}
