// What scripts/ios-test.sh makes of xcodebuild, without a Mac: which launches there are, and what it says of the tests.
import assert from "node:assert/strict";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { scratch } from "./helpers.ts";

interface Progress {
  read(text: string): void;
  say(): string;
}
const { launches, createProgress, run } = (await import(new URL("../scripts/ios-tests.mjs", import.meta.url).href)) as {
  launches(args: readonly string[]): string[][];
  createProgress(now: () => number): Progress;
  run(simulator: string, args: string[], limits: { silentMs: number; sayMs: number }): Promise<number>;
};

const [HOME, DOCK] = ["GookoTests/HomeBarTests", "GookoTests/ChatDockTests"];
const only = (tests: string) => `-only-testing:${tests}`;
const skip = (tests: string) => `-skip-testing:${tests}`;

test("the tests that measure the keyboard have the app to themselves, whatever was chosen", () => {
  const cases: [string[], string[][]][] = [
    [[], [[skip(DOCK)], [only(DOCK)]]],
    [
      [skip(HOME)],
      [
        [skip(HOME), skip(DOCK)],
        [only(DOCK), skip(HOME)],
      ],
    ],
    [[only("GookoTests")], [[only("GookoTests"), skip(DOCK)], [only(DOCK)]]],
    [
      [only(HOME), only(DOCK)],
      [[only(HOME), skip(DOCK)], [only(DOCK)]],
    ],
    [
      [only(HOME), only(`${DOCK}/rises()`)],
      [[only(HOME)], [only(`${DOCK}/rises()`)]],
    ],
    [
      [skip(`${DOCK}/rises()`)],
      [
        [skip(`${DOCK}/rises()`), skip(DOCK)],
        [only(DOCK), skip(`${DOCK}/rises()`)],
      ],
    ],
    // One launch where one will do.
    [[only(HOME)], [[only(HOME)]]],
    [[only(DOCK)], [[only(DOCK)]]],
    [[skip(DOCK)], [[skip(DOCK)]]],
  ];
  for (const [args, expected] of cases) assert.deepEqual(launches(args), expected, args.join(" "));
  // Of another suite whose name only begins the same.
  assert.deepEqual(launches([only(`${DOCK}Extra`)]), [[only(`${DOCK}Extra`)]]);
  assert.deepEqual(launches(["-parallel-testing-enabled", "NO", only(HOME)]), [["-parallel-testing-enabled", "NO", only(HOME)]]);
});

/** As Xcode 27 writes them: the two name their test in different places. */
const event = (name: string, test: string) => {
  const identifier = { _type: { _name: "String" }, _value: test };
  const structuredPayload = name === "testFinished" ? { test: { identifier }, testStatus: { _value: "Success" } } : { testIdentifier: { identifier } };
  return `${JSON.stringify({ _type: { _name: "StreamedEvent" }, name: { _type: { _name: "String" }, _value: name }, structuredPayload })}\n`;
};

test("it says which tests run and for how long, the longest first", () => {
  let now = 0;
  const progress = createProgress(() => now);
  // Each of its arguments is a run of `each(_:)`.
  const each = [event("testStarted", "A/each(_:)"), event("testStarted", "A/each(_:)"), event("testFinished", "A/each(_:)")].join("");
  const told = event("testStarted", "A/slow()") + event("testStarted", "A/quick()") + event("logTextAppended", "B") + event("testFinished", "A/quick()") + each;
  // As a file grows: in pieces that end anywhere.
  progress.read(told.slice(0, 90));
  progress.read(told.slice(90));
  now = 70_000;
  progress.read(event("testStarted", "C/next()"));
  now = 72_000;
  assert.equal(progress.say(), "2 tests have ended, running: A/slow() (72 s), A/each(_:) (72 s), C/next() (2 s)");
});

test("an xcodebuild that hangs is stopped, and the tests that ran are named", async (t) => {
  const dir = scratch("ios-tests");
  const before = process.env.PATH;
  // It builds, says that a test has started, and then nothing more.
  const fake = `#!/bin/sh
echo "$1" >> ${dir}/ran
[ "$1" = build-for-testing ] && exit 0
while [ "$1" != -resultStreamPath ]; do shift; done
cat ${dir}/event >> "$2"
exec sleep 60
`;
  writeFileSync(join(dir, "event"), event("testStarted", "ChatDockTests/hangs()"));
  writeFileSync(join(dir, "xcodebuild"), fake);
  writeFileSync(join(dir, "xcrun"), "#!/bin/sh\n");
  for (const name of ["xcodebuild", "xcrun"]) chmodSync(join(dir, name), 0o755);
  process.env.PATH = `${dir}${delimiter}${before}`;
  const said = t.mock.method(console, "log", () => undefined);
  const code = await run("a-simulator", [], { silentMs: 2_000, sayMs: 60_000 }).finally(() => (process.env.PATH = before));
  assert.notEqual(code, 0);
  assert.match(String(said.mock.calls.at(-1)?.arguments[0]), /so it was stopped: 0 tests have ended, running: ChatDockTests\/hangs\(\) \(\d+ s\)$/);
  // Nor is the other launch tried in the same state.
  assert.equal(readFileSync(join(dir, "ran"), "utf8"), "build-for-testing\ntest-without-building\n");
});
