// What an app is told of a turn, in every way one goes (turn-scenes.ts): at each frame, what an app that was there from
// the start shows is what one shows that opens the conversation at that moment, nothing read goes away or stands twice,
// and no step goes back. An upgrade of Durable that changes what `pi.live` says fails here first.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { after, describe, test } from "node:test";
import type { ServerMessage } from "../../src/protocol.ts";
import { type Facts, facts, NOTHING, take, wordsOf } from "../turn-reader.ts";
import { type Played, playScene, SCENES, strayIn } from "./turn-scenes.ts";

/**
 * Each scene as it once went, for the apps' own tests: the frames, and what is to be shown after those at which something
 * else begins. Recorded anew with GOOKO_UPDATE_FIXTURES=1.
 */
const RECORDED = new URL("../fixtures/turn-scenes.json", import.meta.url);
interface Recorded {
  readonly name: string;
  readonly about: string;
  readonly frames: readonly ServerMessage[];
  readonly shows: readonly { readonly after: number; readonly facts: Facts }[];
}

/** Without the words that only fill the model's memory, and where it was played. */
function recorded(name: string, about: string, { frames }: Played): Recorded {
  const plain = <T>(value: T): T =>
    JSON.parse(
      JSON.stringify(value)
        .replace(/(pad ){9,}/g, "pad ")
        .replace(/\/[^" ]*\/repo(?=[/"])/g, "/Users/me/repo"),
    );
  const isOther = (i: number) => i === frames.length - 1 || frames[i]!.facts.now?.is !== frames[i + 1]!.facts.now?.is;
  return {
    name,
    about,
    frames: frames.map(({ frame }) => plain(frame)),
    shows: frames.flatMap(({ facts }, i) => (isOther(i) ? [{ after: i, facts: plain(facts) }] : [])),
  };
}

const now: Recorded[] = [];
/** All that any of them was told to do. */
const told = new Set<string>();

describe("a turn as an app is told of it", { concurrency: 4 }, () => {
  for (const scene of SCENES) {
    test(`${scene.name}: ${scene.about}`, { timeout: 60_000 }, async () => {
      const played = await playScene(scene);
      assert.equal(played.watch.problems.join("\n"), "");
      assert.equal(strayIn(played.watch.nows.slice(1), scene.goes), undefined);
      for (const is of played.watch.nows) told.add(is);
      assert.ok(!JSON.stringify(played.stored).includes('"tail":'), "what a step showed while it ran is stored with its result");
      now.push(recorded(scene.name, scene.about, played));
    });
  }
  after(() => {
    if (!process.env.GOOKO_UPDATE_FIXTURES) return;
    const inOrder = SCENES.flatMap(({ name }) => now.filter((one) => one.name === name));
    writeFileSync(RECORDED, `[\n${inOrder.map((one) => JSON.stringify(one)).join(",\n")}\n]\n`);
  });
});

test("everything a turn can do is told in one of them", (ctx) => {
  if (now.length < SCENES.length) return ctx.skip("not all of them were played");
  const all = new Set(SCENES.flatMap(({ goes }) => goes));
  assert.deepEqual(
    [...all].filter((is) => !told.has(is)),
    [],
  );
});

test("a state that flashes up, or one it goes back to, is found", () => {
  const goes = ["starting", "thinking", "saying", "closing", "-"];
  assert.equal(strayIn(goes, goes), undefined);
  assert.equal(strayIn(["starting", "saying", "closing", "-"], goes), undefined, "what was over already");
  assert.ok(strayIn(["starting", "thinking", "saying", "thinking", "closing", "-"], goes));
  assert.ok(strayIn(["starting", "thinking", "saying", "thinking", "saying", "closing", "-"], goes));
  assert.ok(strayIn(["starting", "thinking", "writing", "saying", "closing", "-"], goes));
  assert.ok(strayIn(["starting", "thinking", "saying", "closing"], goes), "it never ends");
});

test("the recorded turns read as they were recorded: both apps are held to them", () => {
  const scenes: readonly Recorded[] = JSON.parse(readFileSync(RECORDED, "utf8"));
  assert.deepEqual(
    scenes.map(({ name }) => name),
    SCENES.map(({ name }) => name),
  );
  for (const { name, frames, shows } of scenes) {
    let view = NOTHING;
    const nows = shows.map(({ facts }) => facts.now?.is ?? "-");
    assert.deepEqual(nows.slice(1), SCENES.find((scene) => scene.name === name)?.goes, `${name} was recorded with something left out`);
    frames.forEach((frame, i) => {
      view = take(view, frame);
      const expected = shows.find((show) => show.after === i);
      if (expected) assert.equal(wordsOf(facts(view)), wordsOf(expected.facts), `${name}, frame ${i}`);
    });
  }
});
