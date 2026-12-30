import assert from "node:assert/strict";
import { test } from "node:test";
import { answerError, clientError, clientFailure, errorText, invalidParams, wireError } from "../src/client-errors.ts";

test("Pi's answer that no account is there names the way in the app, a member's the admin; another error stays its own", () => {
  const pi = new Error("prompt: No API key found for anthropic.\n\nUse /login to log into a provider. See: /pi/docs/providers.md");
  for (const owner of [true, false]) {
    const text = errorText(pi, "zh-CN", owner);
    assert.doesNotMatch(text, /\/login|API key/);
    assert.equal(/设置/.test(text), owner);
  }
  const other = "MCP server acme: No API key found for the search tool";
  assert.equal(errorText(new Error(other), "en"), other);
});

test("what a tool is told to call next stays with the model: an app shows the error alone", () => {
  const gone = clientError("No such note: a", "没有这条笔记：a", "not_found", "list_notes lists them.");
  assert.match(gone.message, /list_notes/);
  for (const language of ["en", "zh-CN"] as const) assert.doesNotMatch(wireError(gone, language).message, /list_notes/);
});

test("an error for an app has its kind and its words, in the person's language, and never a stack", () => {
  assert.deepEqual(wireError(clientError("Gone", "没有了", "not_found"), "zh-CN"), { code: "not_found", message: "没有了" });
  assert.deepEqual(wireError(invalidParams("id is required"), "zh-CN"), { code: "invalid_params", message: "id is required" });
  assert.deepEqual(wireError(new Error("git: not a repository"), "en"), { code: "failed", message: "git: not a repository" });
  assert.equal(wireError(new Error("prompt: No API key found for anthropic."), "en").code, "not_configured");
});

test("an error nobody foresaw is in the log under the number the app shows; one meant for the person is not", async (t) => {
  let logged = "";
  t.mock.method(process.stderr, "write", (text: string, ...rest: unknown[]) => {
    logged += text;
    for (const done of rest) if (typeof done === "function") done();
    return true;
  });
  const asked = { language: "zh-CN", what: "sessions.diff.get", user: "u_1", conversation: "c_1" } as const;
  assert.deepEqual(answerError(clientError("Gone", "没有了", "not_found"), asked), { code: "not_found", message: "没有了" });
  assert.equal(answerError(clientError("Gone", "没有了"), { ...asked, as: "内部错误" }).message, "没有了", "its own words are for the person");
  assert.equal(logged, "");
  // Words of its own around one that nobody foresaw: both.
  assert.match(answerError(clientFailure(new Error("EADDRINUSE"), "Couldn’t listen", "无法监听"), asked).message, /^无法监听（错误编号 /);
  assert.match(logged, /ref=[0-9a-f]{6} .*error="Couldn’t listen"[\s\S]*EADDRINUSE/);
  logged = "";
  const { code, message } = answerError(new Error("git: not a repository"), asked);
  assert.equal(code, "failed");
  const ref = /^git: not a repository（错误编号 ([0-9a-f]{6})）$/.exec(message)?.[1];
  assert.ok(ref, message);
  assert.match(logged, new RegExp(`ERROR request: failed ref=${ref} what=sessions\\.diff\\.get user=u_1 conversation=c_1 error="git: not a repository"`));
  assert.match(
    answerError(new Error("/secret/path"), { ...asked, language: "en", as: "Couldn’t read the file" }).message,
    /^Couldn’t read the file \(error [0-9a-f]{6}\)$/,
  );
});
