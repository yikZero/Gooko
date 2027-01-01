// The turns of test/fixtures/turn-scenes.json as the desktop app shows them, frame by frame: its client takes the frames
// the server sent, and what is drawn of them is put together by the app's own code. At each frame nothing that was said
// goes away, changes or stands twice, also where a frame was lost on the way.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { assembleTurnBase, withWritten } from "../apps/desktop/src/turnAssembly.ts";
import { foldedTurn, nowLine, standingSteps, turnsGoingOn, withoutOpenThought, workGroups } from "../apps/desktop/src/turnWork.ts";
import type { ProjectedEntry, ServerMessage } from "../src/protocol.ts";
import { fakeClient } from "./fake-desktop.ts";
import { type Facts, facts, wordsOf } from "./turn-reader.ts";

interface Scene {
  readonly name: string;
  readonly frames: readonly ServerMessage[];
  readonly shows: readonly { readonly after: number; readonly facts: Facts }[];
}
const scenes: readonly Scene[] = JSON.parse(readFileSync(new URL("fixtures/turn-scenes.json", import.meta.url), "utf8"));

type Client = Awaited<ReturnType<typeof fakeClient>>["client"];
type View = ReturnType<Client["view"]>;
type Assistant = Extract<ProjectedEntry, { readonly kind: "assistant" }>;
type Result = Extract<ProjectedEntry, { readonly kind: "tool_result" }>;

/** Each turn as it is drawn: its groups, in order. */
function drawn({ entries, turn }: View) {
  const results = new Map(entries.flatMap((entry) => (entry.kind === "tool_result" ? [[entry.callId, entry as Result] as const] : [])));
  const ids = [...new Set([...entries.flatMap((entry) => ("turn" in entry && entry.turn !== undefined ? [entry.turn] : [])), ...(turn?.id ? [turn.id] : [])])];
  return ids.map((id) => {
    const live = turn?.id === id ? turn : undefined;
    const of = entries.filter((entry): entry is Assistant => entry.kind === "assistant" && entry.turn === id);
    const base = assembleTurnBase({ entries: of, results, ...(live ? { steps: live.steps } : {}) });
    const groups = workGroups(withWritten(base, live?.answer?.parts));
    return { id, live, base, groups };
  });
}

/** The app's view after each frame. `lost`: the frame that never arrives, after which it asks for everything again. */
async function play(ctx: test.TestContext, { frames }: Scene, each: (view: View, at: number) => void, lost = -1): Promise<View> {
  let asked = 0;
  const { client, bridge } = await fakeClient(ctx, (message) => {
    if (message.t === "subscribe") asked += 1;
  });
  const conversation = "conversation" in frames[0]! ? String(frames[0].conversation) : "";
  bridge.onStatus("connected");
  ctx.after(client.subscribe(conversation));
  for (const [at, frame] of frames.entries()) {
    if (at === lost) continue;
    const before = asked;
    bridge.onMessage(frame);
    if (asked > before) {
      // The server answers with all of it as it is by now.
      const whole = await play(ctx, { name: "", frames: frames.slice(0, at + 1), shows: [] }, () => {});
      const { epoch = 0, entries, total, state, unsent, turn, dock } = whole;
      const seq = "seq" in frame && typeof frame.seq === "number" ? frame.seq : 0;
      bridge.onMessage({
        t: "snapshot",
        conversation,
        epoch,
        seq,
        entries,
        total,
        state,
        unsent,
        draft: { parts: [] },
        ...(turn ? { turn } : {}),
        ...(dock ? { dock } : {}),
      });
    }
    each(client.view(conversation), at);
  }
  return client.view(conversation);
}

/** Holds each view to the one before it: what was said stays, grows and stands once. */
function keepsWords({ name }: Scene, how: string): (view: View, at: number) => void {
  let before = new Map<string, string>();
  return (view, at) => {
    const groups = drawn(view).flatMap((turn) => turn.groups);
    const keys = groups.map(({ key }) => key).filter((key) => key !== "after:");
    assert.equal(new Set(keys).size, keys.length, `${how}, frame ${at}: something stands twice: ${keys}`);
    const now = new Map(groups.flatMap(({ key, words }) => (words ? [[key, words.text] as const] : [])));
    // An answer whose agent died was never stored: the model writes it anew.
    const isLost = name === "died-writing" && view.turn?.now.is === "starting";
    if (!isLost)
      for (const [key, text] of before) assert.ok(now.get(key)?.startsWith(text.trimEnd()), `${how}, frame ${at}: "${text}" became "${now.get(key)}"`);
    before = now;
  };
}

for (const scene of scenes) {
  test(`${scene.name}: what was said stays, and there is always a line for what goes on`, async (ctx) => {
    const shows = new Map(scene.shows.map(({ after, facts }) => [after, facts]));
    const keeps = keepsWords(scene, "nothing lost");
    await play(ctx, scene, (view, at) => {
      const expected = shows.get(at);
      if (expected) assert.equal(wordsOf(facts(view)), wordsOf(expected), `frame ${at}`);
      keeps(view, at);
      const turns = drawn(view);
      for (const { live, groups } of turns) {
        if (!live) continue;
        const last = groups.at(-1);
        const { line } = nowLine(live, last, live.now.since + 1000);
        const own = last ? standingSteps(withoutOpenThought(last), true) : [];
        // Between two things said nothing is left without a word on what goes on.
        if (["thinking", "writing", "working", "organizing", "retrying"].includes(live.now.is))
          assert.ok(line, `frame ${at}: nothing says it is ${live.now.is}`);
        if (live.now.is === "saying") assert.ok(last?.words && own.length === 0, `frame ${at}: what it writes has steps under it`);
      }
    });
  });

  test(`${scene.name}: over, its answer stands, and a lost frame changes nothing of it`, async (ctx) => {
    const whole = await play(ctx, scene, () => {});
    for (const { base, groups } of drawn(whole)) {
      if (!base.reply?.done) continue;
      const { kept, answered } = foldedTurn(groups, base.reply, false);
      assert.ok(answered && groups.at(-1)?.key === kept, `the answer is not its last words: ${kept}`);
    }
    // Not the last one: that it is missing shows with the next.
    for (let lost = 1; lost < scene.frames.length - 1; lost += 1)
      assert.equal(wordsOf(facts(await play(ctx, scene, keepsWords(scene, `frame ${lost} lost`), lost))), wordsOf(facts(whole)), `frame ${lost} was lost`);
  });
}

/** The turns before the one at work that stay open with it, as the app of someone who opened the conversation just now has them. */
function openAbove({ entries, turn }: View): readonly string[] {
  const last = new Map(entries.flatMap((entry) => (entry.kind === "assistant" && entry.turn !== undefined ? [[entry.turn, entry] as const] : [])));
  return turn
    ? [
        ...turnsGoingOn(
          [...last].map(([id, entry]) => ({ id, last: entry })),
          turn,
        ),
      ]
    : [];
}

for (const [name, stays] of [
  ["steer", true],
  ["give-way", true],
  ["follow-up", false],
] as const) {
  test(`${name}: what was done before its person wrote ${stays ? "stays open until the run is over" : "has its answer, and folds"}`, async (ctx) => {
    const scene = scenes.find((each) => each.name === name)!;
    const seen = new Set<string>();
    const end = await play(ctx, scene, (view) => {
      for (const id of openAbove(view)) seen.add(id);
      const [first, second] = drawn(view);
      if (second?.live) assert.deepEqual(openAbove(view), stays ? [first!.id] : []);
    });
    assert.equal(seen.size, stays ? 1 : 0);
    assert.deepEqual(openAbove(end), [], "the run is over");
  });
}
