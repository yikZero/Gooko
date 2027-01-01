import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { describe, it } from "node:test";
import { startModel } from "../scripts/demo/model.ts";
import { SCENES, withScenes } from "../scripts/demo/scenes.ts";
import { demoPlaces, seedDemo } from "../scripts/demo/seed.ts";
import { type Answer, type Story, story } from "../scripts/demo/story.ts";
import { projectEntries } from "../src/entry-projection-batch.ts";
import { gookoHome } from "../src/home.ts";
import { mainOf } from "../src/people.ts";
import { run } from "../src/projects/common.ts";
import { mergeSessionPr } from "../src/projects/github.ts";
import { lookUpPrs } from "../src/projects/pr-lookup.ts";
import { Store } from "../src/store.ts";
import { scratch } from "./temp.ts";

// The login Keychain is left alone, as by the demo itself.
process.env.GOOKO_VAULT_KEY = "0".repeat(64);
const plain = story("en");

/** A story of one session that gets `answers`, and how it asks for the next one. */
async function playing(answers: readonly Answer[]) {
  const told: Story = { ...plain, sessions: [{ id: "one", title: "One", createdMinutesAgo: 1, answers }] };
  const model = await startModel(told, 0);
  const ask = (init: RequestInit = {}) =>
    fetch(`${model.url}/v1/messages`, {
      method: "POST",
      headers: { "x-demo-conversation": "one" },
      body: JSON.stringify({ model: "m", tools: [{ name: "bash" }], messages: [] }),
      ...init,
    });
  const words = async (response: Response) => [...(await response.text()).matchAll(/"text_delta","text":"([^"]*)"/g)].map((match) => match[1]).join("");
  return { model, ask, words };
}

describe("demo scenes", () => {
  it("adds the scenes named to the story, in that order, and leaves the story as it is without one", async () => {
    assert.deepEqual(await withScenes(plain, "en", []), plain);
    const told = await withScenes(plain, "zh-CN", ["prs", "ask", "prs"]);
    assert.deepEqual(
      told.sessions.map(({ id }) => id),
      [...plain.sessions.map(({ id }) => id), "scene-prs", "scene-ask"],
    );
    assert.match(told.sessions.at(-1)!.title, /\p{Script=Han}/u);
  });

  it("says which scenes there are when it does not know one", async () => {
    await assert.rejects(withScenes(plain, "en", ["nope"]), (error: Error) => Object.keys(SCENES).every((name) => error.message.includes(name)));
  });

  it("takes a scene from a file, by its path from where the demo was started", async () => {
    const dir = scratch("demo-scene");
    writeFileSync(
      join(dir, "mine.ts"),
      'export default (l: (en: string, zh: string) => string) => ({ about: "mine", main: [{ reply: l("Mine", "我的") }] });\n',
    );
    const told = await withScenes(plain, "zh-CN", ["./mine.ts"], dir);
    assert.deepEqual(told.main.at(-1), { reply: "我的" });
    writeFileSync(join(dir, "empty.ts"), "export const scene = 1;\n");
    await assert.rejects(withScenes(plain, "en", ["./empty.ts"], dir), /default export/);
  });

  it("answers a session by its script: held back until the next, refused first, and again when it was cut off", { timeout: 20_000 }, async () => {
    // Long enough to still be on its way when it is cut off, also on a busy machine.
    const second = "a long second answer ".repeat(10);
    const { model, ask, words } = await playing([{ held: true, refused: 1, blocks: [{ text: "first" }] }, { blocks: [{ text: second }] }]);
    const held = ask();
    // Not one that is not there yet.
    while (model.next() === 0) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal((await held).status, 529);
    assert.equal(await words(await ask()), "first");
    const stop = new AbortController();
    const cut = await ask({ signal: stop.signal });
    stop.abort();
    await assert.rejects(cut.text());
    assert.equal(await words(await ask()), second);
    assert.equal(await words(await ask()), plain.canned);
    assert.equal(model.next(), 0);
  });
});

describe("a demo with every scene", () => {
  const root = scratch("demo-scenes");
  const places = demoPlaces(root);
  const env = { ...process.env, HOME: places.user, PATH: [places.bin, process.env.PATH].join(delimiter) };
  const seeded = (async () => {
    await seedDemo(root, await withScenes(plain, "en", Object.keys(SCENES)), "en", "http://127.0.0.1:1");
    const home = gookoHome({ GOOKO_HOME: places.home });
    return { home, store: new Store(join(home.root, "server", "app.sqlite")) };
  })();

  it("shows tasks reporting back with their pictures, together, and one that failed", async () => {
    const { home, store } = await seeded;
    const main = mainOf(store.accounts.owner().id);
    const cards = store
      .entriesAfter(main, 0)
      .flatMap(({ entry }) => ((entry as { details?: { cards?: { state: string; embeddedFileIds?: string[] }[] } }).details?.cards ? [entry] : []))
      .map((entry) => (entry as { details: { cards: { state: string; embeddedFileIds?: string[] }[] } }).details.cards);
    const [alone, together] = cards.slice(-2);
    assert.equal(alone![0]!.embeddedFileIds?.length, 2);
    assert.deepEqual(
      together!.map((card) => card.state),
      ["done", "error"],
    );
    assert.ok(projectEntries(home, store, main, store.entriesAfter(main, 0)).length > 0);
  });

  it("stops a task on the card of its scene", async () => {
    const { store } = await seeded;
    assert.deepEqual(store.attention.questionSummaries("scene-ask").length, 1);
  });

  it("merges a pull request as `gh` does: the task is over with the last open one, and one that is not open is refused", async () => {
    const { store } = await seeded;
    const task = store.conversation("scene-prs")!;
    const [workspace] = JSON.parse(JSON.stringify(task.workspaces)) as { path: string; base: string }[];
    const numbers = [141, 142, 143, 144];
    const openNow = () =>
      (JSON.parse(readFileSync(join(root, "prs.json"), "utf8")) as { number: number; state: string }[])
        .filter((pr) => pr.state === "OPEN")
        .map((pr) => pr.number);
    const openBefore = openNow();
    const urls = numbers.map((number) => `https://github.com/acme/scenes/pull/${number}`);
    const look = async () => {
      for (const pr of (await lookUpPrs({ branches: [], urls }, env))!.named) store.prs.record(task.id, pr, "worked");
      return store.prs.badge(task.id)?.open?.count;
    };
    assert.equal(await look(), 3);
    await mergeSessionPr(workspace!.path, { url: urls[1]! }, "squash", true, env);
    assert.equal(await look(), 2);
    assert.equal(store.prs.merged(task.id), undefined);
    for (const url of urls.slice(2)) await mergeSessionPr(workspace!.path, { url }, "squash", true, env);
    await look();
    assert.deepEqual(store.prs.merged(task.id)?.merged, numbers);
    // Those of the other tasks are left as they were.
    assert.ok(openBefore.includes(128));
    assert.deepEqual(
      openNow(),
      openBefore.filter((number) => !numbers.includes(number)),
    );
    const ghMerge = (number: string) => run("gh", ["pr", "merge", number, "--squash", "--repo", "acme/scenes"], { env });
    await assert.rejects(ghMerge("142"), /not mergeable/);
    await assert.rejects(ghMerge("999"), /no pull requests/);
  });
});
