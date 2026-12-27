import assert from "node:assert/strict";
import test from "node:test";
import { chromeOn } from "../src/managed-chrome.ts";

const dir = "/Users/me/Library/Application Support/Gooko/browsers/u1";
const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

test("a person's browser is found on their folder, never another person's, a helper or the command that starts it", () => {
  const others = [
    `  90 /usr/bin/open -g -n -a /Applications/Google Chrome.app --args --user-data-dir=${dir} --remote-debugging-port=9001`,
    `  91 ${chrome} --user-data-dir=${dir}2 --remote-debugging-port=9002 --no-startup-window`,
    `  92 ${chrome} --user-data-dir=${dir} copy --remote-debugging-port=9003`,
    `  93 ${chrome} Helper --type=renderer --user-data-dir=${dir} --remote-debugging-port=9004`,
    `  94 ${chrome}`,
  ];
  assert.equal(chromeOn(dir, others.join("\n")), undefined);
  const own = `  95 ${chrome} --user-data-dir=${dir} --remote-debugging-port=9005 --no-startup-window`;
  assert.deepEqual(chromeOn(dir, [...others, own].join("\n")), { pid: 95, port: 9005 });
});

test("a browser started on the folder without a debugging port is found, so that no second one is started on it", () => {
  assert.deepEqual(chromeOn(dir, `  95 ${chrome} --user-data-dir=${dir}`), { pid: 95 });
});
