// A coding session's prompt stays cached while it waits (src/agent/cache-warmer.ts), through all of Gooko and whatever
// engine runs it: a warming that stops costs money and shows nowhere else. Its rule and its timing are test/cache-warming.test.ts's.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { WireRequest } from "../fixtures/mock-anthropic.ts";
import { until } from "../helpers.ts";
import { LAB_MODEL, promptLab } from "./prompt-lab.ts";

test("a session's cache is refreshed while a command runs in its turn and once the turn is over, and the next message reads it", {
  timeout: 90_000,
}, async () => {
  const lab = await promptLab("cache-warming", { mcp: false });
  try {
    // Pi leaves ten seconds before a cache expires: this one is refreshed after a fifth of a second.
    const file = join(lab.home.piDir, "models.json");
    const models = JSON.parse(readFileSync(file, "utf8"));
    models.providers.anthropic.modelOverrides = { [LAB_MODEL.split("/")[1]!]: { promptCache: { short: 10.2, long: 3600 } } };
    writeFileSync(file, JSON.stringify(models));
    const id = lab.gooko.createSession({ userId: lab.owner, project: lab.project, title: "Lab session", origin: "owner" });
    await until(() => lab.store.conversation(id)?.status === "ready", "the session to be ready");

    const isWarming = ({ body }: WireRequest) => body.max_tokens === 1;
    // Long enough that keeping it cached pays while idle too.
    lab.api.reply = (request) => {
      if (request.conversation === id && !isWarming(request)) lab.api.inflateNext(id, 300_000);
      return undefined;
    };
    const turn = await lab.say(id, `build it [TOOLJSON:bash:${JSON.stringify({ command: "sleep 2", description: "Build" })}]`);
    const inTurn = turn.filter(isWarming);
    assert.ok(inTurn.length > 0, "nothing was refreshed while the command ran");

    const since = () => lab.api.requests.slice(lab.api.requests.indexOf(turn.at(-1)!) + 1).filter((request) => request.conversation === id);
    await until(() => since().filter(isWarming).length >= 2, "the idle session's cache to be refreshed");
    for (const { cache } of [...inTurn, ...since()]) assert.equal(cache.write, 0, "a refresh only reads");

    const next = (await lab.say(id, "and now")).find((request) => !isWarming(request))!;
    assert.ok(next.cache.read > next.cache.write, "the next message reads the cache");
  } finally {
    await lab.close();
  }
});
