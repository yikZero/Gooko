// The runs of xcodebuild behind scripts/ios-test.sh, which has the simulator ready:
//   node scripts/ios-tests.mjs <simulator> [argument of xcodebuild ...]
// Every minute it says which tests run, and it stops one that takes longer than a test may.
import { spawn, spawnSync } from "node:child_process";
import { closeSync, cpSync, existsSync, fstatSync, mkdtempSync, openSync, readdirSync, readSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { pathToFileURL } from "node:url";

/** The tests' app beside Gooko in the same simulator, with settings and a Keychain entry of its own: neither takes the other's. */
const APP = "test.gooko.app";
/** They measure the system's keyboard, which an app has one of: another test can take it, or leave it out at the side for as long as the app runs. */
const ALONE = "GookoTests/ChatDockTests";
/**
 * After this long xcodebuild itself fails a test by its name, ends the app and goes on with the others in a new one. The
 * slowest takes 50 s on a busy Mac and 75 s on GitHub's three cores (January 2027): four times that.
 */
const TEST_LIMIT_S = 300;
/**
 * xcodebuild is ended when no test has started or ended for this long. Longer than the longest it is silent for a reason:
 * five minutes for a simulator's first boot on GitHub, or a test's own limit and the report on it.
 */
const SILENT_LIMIT_MS = 15 * 60_000;
const SAY_EVERY_MS = 60_000;

/** A test, a suite or the bundle: whether `part` is `whole` or in it. */
const isIn = (part, whole) => part === whole || part.startsWith(`${whole}/`);

/**
 * The arguments of each launch of the app for what the caller chose with -only-testing and -skip-testing: the tests of
 * ALONE, as far as they are wanted, go in one of their own, whatever else is chosen.
 */
export function launches(args) {
  const only = [];
  const skip = [];
  const others = [];
  for (const arg of args) {
    const [, kind, tests] = /^-(only|skip)-testing:(.+)$/.exec(arg) ?? [];
    if (kind) (kind === "only" ? only : skip).push(tests);
    else if (/^-(only|skip)-testing$/.test(arg)) throw new Error(`write it ${arg}:GookoTests/<suite>`);
    else others.push(arg);
  }
  const launch = (only, skip) => [...others, ...only.map((tests) => `-only-testing:${tests}`), ...skip.map((tests) => `-skip-testing:${tests}`)];
  const all = only.length === 0 || only.some((tests) => isIn(ALONE, tests));
  const most = only.filter((tests) => !isIn(tests, ALONE));
  const alone = all ? [ALONE] : only.filter((tests) => isIn(tests, ALONE));
  return [
    ...(only.length === 0 || most.length > 0 ? [launch(most, all && !skip.includes(ALONE) ? [...skip, ALONE] : skip)] : []),
    ...(alone.length > 0 && !skip.some((tests) => isIn(ALONE, tests)) ? [launch(alone, skip)] : []),
  ];
}

/** Which tests run, from the events xcodebuild writes as it goes (`-resultStreamPath`). Its output tells them too, cut up by what the system logs. */
export function createProgress(now = Date.now) {
  /** When each began; a test with arguments runs once for each of them, under one name. */
  const running = [];
  let rest = "";
  let ended = 0;
  let changed = now();
  return {
    read(text) {
      const lines = (rest + text).split("\n");
      rest = lines.pop();
      for (const line of lines) {
        // Most are the build's log, and long.
        if (!/"test(?:Started|Finished)"/.test(line)) continue;
        const { name, structuredPayload: about } = JSON.parse(line);
        if (name?._value === "testStarted") running.push({ test: about?.testIdentifier?.identifier?._value, since: now() });
        else if (name?._value === "testFinished") {
          const at = running.findIndex(({ test }) => test === about?.test?.identifier?._value);
          if (at >= 0) running.splice(at, 1);
          ended += 1;
        } else continue;
        changed = now();
      }
    },
    silentFor: () => now() - changed,
    /** The longest first: many begin together and wait for the main thread, and one that hangs is soon at the front. */
    say() {
      const named = running.slice(0, 5).map(({ test, since }) => `${test} (${Math.round((now() - since) / 1000)} s)`);
      const more = running.length - named.length;
      return `${ended} tests have ended, ${named.length ? `running: ${named.join(", ")}${more ? ` and ${more} more` : ""}` : "none is running"}`;
    },
  };
}

/** The xcodebuild at work, and what ends it. */
let stop = () => undefined;
let told = false;
async function xcodebuild(args) {
  if (told) return 1;
  const child = spawn("xcodebuild", args, { stdio: "inherit" });
  stop = () => {
    child.kill("SIGTERM");
    setTimeout(() => child.kill("SIGKILL"), 20_000).unref();
  };
  return new Promise((resolve, reject) => child.once("error", reject).once("exit", (code) => resolve(code ?? 1)));
}

/** One launch, watched; what it exits with, and whether it was ended here. */
async function test(args, folder, limits) {
  const stream = join(folder, "events");
  writeFileSync(stream, "");
  const events = openSync(stream, "r");
  const progress = createProgress();
  const decoder = new StringDecoder("utf8");
  let at = 0;
  const look = () => {
    const bytes = Buffer.alloc(Math.max(0, fstatSync(events).size - at));
    const read = readSync(events, bytes, 0, bytes.length, at);
    at += read;
    progress.read(decoder.write(bytes.subarray(0, read)));
  };
  /** Why it was ended from here. */
  let why;
  let said = Date.now();
  const timer = setInterval(() => {
    look();
    if (why) return;
    if (progress.silentFor() > limits.silentMs) {
      why = `No test has started or ended for ${Math.round(limits.silentMs / 60_000)} min`;
      stop();
    } else if (Date.now() - said >= limits.sayMs) {
      said = Date.now();
      console.log(`==> ${progress.say()}`);
    }
  }, 1_000);
  const code = await xcodebuild(["test-without-building", ...args, "-resultStreamPath", stream]).finally(() => clearInterval(timer));
  look();
  closeSync(events);
  if (told) why = "Told to stop";
  if (why) console.log(`==> ${why}, so it was stopped: ${progress.say()}`);
  return { code: why ? code || 1 : code, ended: Boolean(why) };
}

/** Builds and tests on `simulator`; what to exit with. */
export async function run(simulator, args, limits = { silentMs: SILENT_LIMIT_MS, sayMs: SAY_EVERY_MS }) {
  const folder = mkdtempSync(join(tmpdir(), "gooko-ios-tests-"));
  try {
    const at = args.indexOf("-resultBundlePath");
    const [, result] = at < 0 ? [] : args.splice(at, 2);
    // As xcodebuild itself has it, and before the tests have run for minutes.
    if (result && existsSync(result)) throw new Error(`there is something at -resultBundlePath already: ${result}`);
    const project = ["-project", "Gooko.xcodeproj", "-scheme", "Gooko", "-destination", `id=${simulator}`, "-derivedDataPath", "DerivedData"];
    const common = [...project, "CODE_SIGNING_ALLOWED=NO", `GOOKO_BUNDLE_ID=${APP}`];
    const chosen = launches(args);
    const built = await xcodebuild(["build-for-testing", ...args.filter((arg) => !/^-(only|skip)-testing:/.test(arg)), ...common]);
    if (built !== 0) return built;
    const limit = ["-default-test-execution-time-allowance", `${TEST_LIMIT_S}`, "-maximum-test-execution-time-allowance", `${TEST_LIMIT_S}`];
    // The words and dates the tests expect, whatever language the simulator was left in.
    const fixed = ["-testLanguage", "en", "-testRegion", "US", "-test-timeouts-enabled", "YES", ...limit];
    let failed = 0;
    for (const [index, launch] of chosen.entries()) {
      if (index > 0) console.log(`==> ${ALONE}, in an app of its own`);
      const { code, ended } = await test([...launch, ...common, ...fixed, "-resultBundlePath", join(folder, `${index}.xcresult`)], folder, limits);
      failed = code || failed;
      if (ended) break;
    }
    if (result) {
      const parts = readdirSync(folder).filter((name) => name.endsWith(".xcresult"));
      // One alone: of the only launch, or the other did not get as far as its result.
      if (parts.length === 1) cpSync(join(folder, parts[0]), result, { recursive: true, verbatimSymlinks: true });
      else if (parts.length > 1) {
        const merged = spawnSync("xcrun", ["xcresulttool", "merge", "--output-path", result, ...parts.map((name) => join(folder, name))], {
          stdio: "inherit",
        });
        failed ||= merged.status ?? 1;
      }
    }
    return failed;
  } finally {
    rmSync(folder, { recursive: true, force: true });
    // Else the simulator has two Gookos, and a gooko:// link may open this one.
    spawnSync("xcrun", ["simctl", "uninstall", simulator, APP], { stdio: "ignore" });
  }
}

// Not `import.meta.main`: where a runner's own Node does not know it, no test would run, and the job would pass.
if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  const [simulator, ...args] = process.argv.slice(2);
  // Ends once xcodebuild has: until then the simulator and the turn (scripts/turn.mjs) are still taken.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => {
      told = true;
      stop();
    });
  }
  process.exitCode = await run(simulator, args);
}
