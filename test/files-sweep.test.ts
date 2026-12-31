// The daily sweep of uploads nobody sent: what it must leave to a person who is still writing, and that it runs at all.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { storedBlobPath, thumbPath, writeBlobBufferSync } from "../src/files/blobs.ts";
import { runFilesGc } from "../src/files/gc.ts";
import { queryUserStagedStats } from "../src/files/store.ts";
import { cleanUpDaily } from "../src/gooko/cleanup.ts";
import { UpkeepCoordinator } from "../src/gooko/upkeep.ts";
import type { FileObject } from "../src/protocol.ts";
import type { Store } from "../src/store.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore, until } from "./helpers.ts";

const DAY = 86_400_000;
const never = new AbortController().signal;

function setup() {
  const home = testHome(scratch("files-sweep"));
  const path = join(home.root, "app.sqlite");
  const store = testStore(path);
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: home.root, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  return { home, path, store };
}

/** A picture put into the composer so many days ago. */
function uploaded(home: { root: string }, store: Store, name: string, daysAgo: number): FileObject {
  const at = Date.now() - daysAgo * DAY;
  const { id, size, path } = writeBlobBufferSync(home, Buffer.from(name));
  store.files.upsertFile({ id, size, createdAt: at });
  store.files.insertRef({
    ...{ fileId: id, conversationId: TEST_MAIN, entryId: "__staged__", role: "upload", createdAt: at },
    ...{ name, mediaType: "image/png" },
  });
  utimesSync(path, new Date(at), new Date(at));
  const thumb = thumbPath(home, id, ".jpg");
  mkdirSync(dirname(thumb), { recursive: true });
  writeFileSync(thumb, "small");
  utimesSync(thumb, new Date(at), new Date(at));
  return { id, name, mediaType: "image/png", size };
}

/** What the daily cleanup looks at besides these files. */
const others = (home: { root: string }) => ({ atRest: () => true, trashLedger: join(home.root, "trash.json") });

const sweep = (home: { root: string }, store: Store, now = Date.now()) => runFilesGc(home, store.files.db, { apply: true, now });

test("a picture that waited in a draft for over a week can still be sent, and put back when that fails", async () => {
  const { home, store } = setup();
  try {
    const picture = uploaded(home, store, "waiting.png", 10);
    const mine = () => store.files.resolveOwned(TEST_USER, [{ id: picture.id }]).length;
    store.setDraft(TEST_MAIN, "look", Date.now() - 9 * DAY, [picture]);
    await sweep(home, store);
    assert.ok(storedBlobPath(home, picture.id), "the draft holds it");

    // The iPhone empties the draft first; the message comes after it, and a sweep may come in between.
    store.setDraft(TEST_MAIN, "", Date.now(), []);
    await sweep(home, store);
    assert.equal(mine(), 1, "the message on its way may take it");
    store.recordCommand("k-1", TEST_MAIN, { type: "prompt", message: "look" }, { files: [picture] });

    // It fails, long after: the composer takes the picture back and saves the draft again.
    store.files.db.prepare("DELETE FROM file_refs WHERE entry_id = '__staged__'").run();
    store.setCommandState("k-1", "failed", "no model");
    await sweep(home, store);
    assert.equal(mine(), 1, "the draft may have it back");
    assert.ok(existsSync(thumbPath(home, picture.id, ".jpg")));
  } finally {
    store.close();
  }
});

test("a queued message taken back leaves its pictures to the draft it goes to", () => {
  const { home, store } = setup();
  try {
    const [kept, dropped] = [uploaded(home, store, "kept.png", 0), uploaded(home, store, "dropped.png", 0)];
    store.recordCommand("k-1", TEST_MAIN, { type: "follow_up", message: "look" }, { files: [kept, dropped] });
    store.setCommandState("k-1", "sent", undefined, "queued");
    store.files.db.prepare("DELETE FROM file_refs WHERE entry_id = '__staged__'").run();
    store.updateQueuedCommand("k-1", { type: "follow_up", message: "look", files: [kept] });
    store.cancelQueued(TEST_MAIN, ["k-1"]);
    assert.equal(store.files.resolveOwned(TEST_USER, [{ id: kept.id }, { id: dropped.id }]).length, 2);
  } finally {
    store.close();
  }
});

test("a file already sent does not count as waiting to be sent when the draft lets go of it", async () => {
  const { home, store } = setup();
  try {
    const picture = uploaded(home, store, "sent.png", 10);
    store.setDraft(TEST_MAIN, "look", Date.now() - 9 * DAY, [picture]);
    await sweep(home, store);
    // The desktop app sends first and empties the draft after.
    store.recordCommand("k-1", TEST_MAIN, { type: "prompt", message: "look" }, { files: [picture] });
    store.setDraft(TEST_MAIN, "", Date.now(), []);
    assert.equal(queryUserStagedStats(store.files.db, TEST_USER).bytes, 0, "nothing taken off what they may upload");
    store.setCommandState("k-1", "failed", "no model");
    assert.equal(store.files.resolveOwned(TEST_USER, [{ id: picture.id }]).length, 1);
  } finally {
    store.close();
  }
});

test("a picture taken out of a draft goes a week after that, one never sent a week after its upload", async () => {
  const { home, store } = setup();
  try {
    const [abandoned, takenOut] = [uploaded(home, store, "abandoned.png", 8), uploaded(home, store, "taken-out.png", 8)];
    store.setDraft(TEST_MAIN, "look", Date.now() - DAY, [takenOut]);
    store.setDraft(TEST_MAIN, "look", Date.now(), []);
    await sweep(home, store);
    assert.equal(storedBlobPath(home, abandoned.id), undefined);
    assert.equal(existsSync(thumbPath(home, abandoned.id, ".jpg")), false);
    assert.ok(storedBlobPath(home, takenOut.id));
    await sweep(home, store, Date.now() + 8 * DAY);
    assert.equal(storedBlobPath(home, takenOut.id), undefined);
  } finally {
    store.close();
  }
});

test("a picture chosen again while the sweep runs stays, whenever it comes", async () => {
  const { home, store } = setup();
  try {
    const pictures = Array.from({ length: 400 }, (_, i) => uploaded(home, store, `old-${i}.png`, 8));
    const again = new Set<string>();
    let done = false;
    const running = sweep(home, store).finally(() => {
      done = true;
    });
    for (let i = pictures.length - 1; i >= 0 && !done; i -= 1) {
      const { id, name, size } = pictures[i]!;
      writeBlobBufferSync(home, Buffer.from(name));
      store.files.upsertFile({ id, size });
      store.files.insertRef({ fileId: id, conversationId: TEST_MAIN, entryId: "__staged__", role: "upload", name, mediaType: "image/png" });
      again.add(id);
      await nextTurn();
    }
    await running;
    assert.ok(again.size > 0);
    for (const id of again) {
      assert.ok(storedBlobPath(home, id));
      assert.equal(store.files.resolveOwned(TEST_USER, [{ id }]).length, 1);
    }
  } finally {
    store.close();
  }
});

test("the server sweeps once a day by itself, a restart in between or not", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { home, path, store: first } = setup();
  let store = first;
  const start = () => {
    const stop = new AbortController();
    const host = { command: () => undefined, retire: () => undefined, isBusy: () => false, isRunning: () => false, internal: async () => undefined };
    const upkeep = new UpkeepCoordinator({
      home,
      store,
      host: { ...host, listChanged: () => undefined } as never,
      noteTo: () => undefined,
      cleanup: others(home),
    });
    upkeep.start(() => false, stop.signal);
    return stop;
  };
  try {
    const old = uploaded(home, store, "old.png", 8);
    let stop = start();
    t.mock.timers.tick(10 * 60_000);
    await until(() => storedBlobPath(home, old.id) === undefined);

    stop.abort();
    store.close();
    store = testStore(path);
    const next = uploaded(home, store, "next.png", 8);
    stop = start();
    t.mock.timers.tick(10 * 60_000);
    await cleanUpDaily({ home, store, ...others(home) }, never);
    assert.ok(storedBlobPath(home, next.id), "swept already today");
    await cleanUpDaily({ home, store, ...others(home) }, never, Date.now() + DAY);
    assert.equal(storedBlobPath(home, next.id), undefined);
    stop.abort();
  } finally {
    store.close();
  }
});

test("a sweep the server's end cuts short leaves the closed store alone, and one that fails ends nothing", async () => {
  const { home, store } = setup();
  const old = uploaded(home, store, "old.png", 8);
  const stop = new AbortController();
  const running = cleanUpDaily({ home, store, ...others(home) }, stop.signal);
  stop.abort();
  store.close();
  await running;
  assert.ok(storedBlobPath(home, old.id));
  await cleanUpDaily({ home, store, ...others(home) }, never);
});
