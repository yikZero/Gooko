// The evidence of finished tasks: what goes after a month, and that nothing a message shows goes with it.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pruneEvidence } from "../src/evidence.ts";
import { FileScanQueue } from "../src/files/scan-queue.ts";
import { MAX_KEPT_FILE_BYTES } from "../src/files/types.ts";
import { inSlices } from "../src/slices.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore } from "./helpers.ts";

const DAY = 86_400_000;

function setup() {
  const home = testHome(scratch("evidence"));
  const store = testStore(join(home.root, "app.sqlite"));
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: home.root, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  const scans = new FileScanQueue({ home, store, db: store.files.db });
  let n = 0;
  const say = async (id: string, text: string, daysAgo: number, copied = true) => {
    const timestamp = new Date(Date.now() - daysAgo * DAY).toISOString();
    const entry = { id: `e${++n}`, type: "message", timestamp, message: { role: "assistant", content: [{ type: "text", text }] } };
    store.appendEntries(id, [entry]);
    if (copied) await scans.prescanEntry(id, entry.id, entry, 30_000);
  };
  const task = (id: string) => {
    store.upsertConversation({ id, kind: "session", cwd: home.root, title: id, userId: TEST_USER, ownerConversation: TEST_MAIN });
    // Made long ago too: the row says now.
    store.files.db.prepare("UPDATE conversations SET created_at = 1 WHERE id = ?").run(id);
    return join(home.sessionsDir, id, "evidence");
  };
  const file = (path: string, daysAgo = 40) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, path);
    utimesSync(path, new Date(Date.now() - daysAgo * DAY), new Date(Date.now() - daysAgo * DAY));
    return path;
  };
  const finish = (id: string, daysAgo: number) => {
    store.tasks.update(id, { doneAt: Date.now() - daysAgo * DAY, doneBy: "person" }, Date.now());
    store.archiveConversation(id);
  };
  const prune = (now = Date.now(), pause = inSlices()) => pruneEvidence(home, store, pause, now);
  return { home, store, say, task, file, finish, prune };
}

test("what a message links and nobody copied stays, whichever conversation it is in; the rest goes, never through a link", async () => {
  const { home, store, say, task, file, finish, prune } = setup();
  try {
    const dir = task("done");
    const outside = file(join(home.root, "outside", "mine.png"));
    const [unused, shown, missed, fromMain] = ["unused.png", "shown.txt", "missed.png", "from-main.png"].map((name) => file(join(dir, name))) as [
      string,
      string,
      string,
      string,
    ];
    const live = file(join(dir, "live.png"));
    const big = file(join(dir, "big.bin"));
    truncateSync(big, MAX_KEPT_FILE_BYTES + 1);
    utimesSync(big, 0, 0);
    const browsed = file(join(dir, "report", "deep", "page.txt"));
    symlinkSync(dirname(outside), join(dir, "elsewhere"));
    await say("done", `[shown](${shown}) [big](${big}) [all](${join(dir, "report")})`, 40);
    await say("done", "![missed]($GOOKO_EVIDENCE_DIR/missed.png)", 40, false);
    await say(TEST_MAIN, `![from main](${fromMain})`, 1, false);
    await say(TEST_MAIN, `[live](gooko://fs?kind=file&path=${encodeURIComponent(live)})`, 1, false);
    finish("done", 31);
    // One nobody can read does not keep the others.
    const closed = task("closed");
    file(join(closed, "x.png"));
    chmodSync(closed, 0);
    finish("closed", 31);

    await prune();
    assert.deepEqual(
      [unused, shown, missed, fromMain, live, big, browsed].map((path) => existsSync(path)),
      [false, false, true, true, true, true, true],
    );
    assert.ok(existsSync(outside));
    chmodSync(closed, 0o700);
    assert.deepEqual(
      store.pendingNotes("done").map((note) => note.subject),
      ["Evidence files"],
    );
  } finally {
    store.close();
  }
});

test("a month counts from the end or the last word, and again after the task was taken up", async () => {
  const { store, say, task, file, finish, prune } = setup();
  try {
    const shot = (id: string) => file(join(task(id), "shot.png"), 90);
    const [open, justDone, again] = [shot("open"), shot("just-done"), shot("again")];
    for (const id of ["open", "just-done", "again"]) await say(id, "Done.", 60);
    finish("just-done", 29);
    finish("again", 50);
    store.tasks.update("again", { doneAt: null, doneBy: null }, Date.now());
    store.files.db.prepare("UPDATE conversations SET status = 'ready' WHERE id = 'again'").run();
    await prune();
    assert.deepEqual(
      [open, justDone, again].map((path) => existsSync(path)),
      [true, true, true],
    );
    finish("again", 0);
    await prune(Date.now() + 29 * DAY);
    assert.deepEqual(
      [open, justDone, again].map((path) => existsSync(path)),
      [true, false, true],
    );
    await prune(Date.now() + 31 * DAY);
    assert.deepEqual(
      [open, again].map((path) => existsSync(path)),
      [true, false],
    );
  } finally {
    store.close();
  }
});

test("a task taken up while its evidence goes keeps the rest", async () => {
  const { store, task, file, finish, prune } = setup();
  try {
    const dir = task("done");
    const files = Array.from({ length: 5 }, (_, i) => file(join(dir, `${i}.png`)));
    finish("done", 40);
    await prune(Date.now(), async () => {
      if (files.some((path) => !existsSync(path))) store.files.db.prepare("UPDATE conversations SET status = 'ready' WHERE id = 'done'").run();
      return true;
    });
    assert.equal(files.filter((path) => existsSync(path)).length, 4);
  } finally {
    store.close();
  }
});
