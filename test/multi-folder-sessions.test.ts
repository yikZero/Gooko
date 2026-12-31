import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import { formatBridgeJson } from "../extensions/bridge-format.ts";
import { ConversationHost } from "../src/conversations.ts";
import { writeBlobBufferSync } from "../src/files/blobs.ts";
import { formatFilesForPiPrompt } from "../src/files/user-entry.ts";
import { handleGookoDialog } from "../src/gooko/dialog.ts";
import { Gooko } from "../src/gooko.ts";
import { getProjectDetail, loadProjects, saveProject, sessionEnv } from "../src/projects.ts";
import type { Command, FileObject } from "../src/protocol.ts";
import { scratchDir } from "../src/scratch.ts";
import { archiveSession } from "../src/sessions/archive.ts";
import { addSessionWorktree, buildSetupProgress, handleSetupAction, runSessionSetup, type SessionLifecycleContext } from "../src/sessions/lifecycle.ts";
import { workspaceContext } from "../src/sessions/workspace-context.ts";
import { receiptOf } from "../src/shared/receipts.ts";
import { shutDown } from "../src/shut-down.ts";
import { git, repoWithUpstream, scratch, TEST_MAIN, TEST_USER, testHome, testStore, until, zhError } from "./helpers.ts";
import { fakeSessionCtx } from "./session-ctx.ts";

test("a failed first send publishes attachments, including after restart", { timeout: 5000 }, async (t) => {
  const root = scratch("first-send");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = testHome(root);
  const db = join(root, "app.sqlite");
  const store = testStore(db);
  const host = new ConversationHost(home, store, { model: "test/mock" });
  const gooko = new Gooko(home, store, host, { scheduler: false, autoGreet: false });
  const clipBlob = writeBlobBufferSync(home, Buffer.alloc(100, 1));
  const file: FileObject = {
    id: clipBlob.id,
    name: "clip.mp4",
    mediaType: "video/mp4",
    size: 100,
    frames: [0, 1000],
  };
  store.files.upsertFile({ id: file.id, sniffedType: file.mediaType, size: file.size, frames: file.frames });
  let id: string;
  try {
    host.beginDrain();
    id = gooko.createSession({ userId: TEST_USER, origin: "owner", files: [file] });
    await new Promise<void>((resolve) => {
      const unwatch = host.watchList((rows) => {
        if (rows.some((row) => row.id === id && row.unsentMessage !== undefined)) {
          unwatch();
          resolve();
        }
      });
    });
    const info = host.list().find((row) => row.id === id);
    assert.deepEqual(info?.unsentFiles, [file]);
    assert.equal(info?.unsentMessage, "");
    store.upsertConversation({
      userId: TEST_USER,
      ownerConversation: TEST_MAIN,
      id: "already-posted",
      kind: "session",
      cwd: root,
      title: "Posted",
      firstFiles: [file],
    });
    const posted = { id: "sent", type: "message", message: { role: "user", content: formatFilesForPiPrompt(home, "already-posted", "", [file]) } };
    store.appendEntries("already-posted", [posted]);
  } finally {
    await shutDown({ host, gooko, store }, 20_000);
  }
  const reopened = testStore(db);
  const restartedHost = new ConversationHost(home, reopened, { model: "test/mock" });
  const restarted = new Gooko(home, reopened, restartedHost, { scheduler: false, autoGreet: false });
  try {
    assert.deepEqual(restartedHost.list().find((row) => row.id === id)?.unsentFiles, [file]);
    assert.equal(reopened.hasFirstMessage("already-posted"), false);
    assert.equal(reopened.clearFirstMessage(id), true);
    assert.equal(restartedHost.list().find((row) => row.id === id)?.unsentFiles, undefined);
  } finally {
    await restarted.stop();
    await restarted.dispose();
    reopened.close();
  }
});

test("a session with a Chinese title gets its branch and folder from the slug", { timeout: 20_000 }, async (t) => {
  const root = scratch("session-slug");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = testHome(root);
  const project = await saveProject(home, { userId: TEST_USER, path: repoWithUpstream(root) });
  const store = testStore(join(root, "app.sqlite"));
  const host = new ConversationHost(home, store, { model: "test/mock" });
  const gooko = new Gooko(home, store, host, { scheduler: false, autoGreet: false });
  try {
    const id = gooko.createSession({ userId: TEST_USER, origin: "gooko", project, worktree: true, title: "离线地图的行程卡片", slug: "Offline maps" });
    await until(() => store.conversation(id)?.status !== "preparing");
    const row = store.conversation(id)!;
    assert.equal(row.title, "离线地图的行程卡片");
    assert.match(row.branch ?? row.error ?? "", /(^|\/)offline-maps$/);
    assert.match(id, /-offline-maps-[0-9a-f]{6}$/);
  } finally {
    await shutDown({ host, gooko, store }, 20_000);
  }
});

test("retrying failed setup after restart sends the first message with its original attachments", async () => {
  const root = scratch("first-send-setup-retry");
  const home = testHome(root);
  const repo = repoWithUpstream(root);
  const project = await saveProject(home, { userId: TEST_USER, path: repo });
  const db = join(root, "app.sqlite");
  const file: FileObject = { id: "b".repeat(64), name: "notes.txt", mediaType: "text/plain", size: 25 };
  const original = testStore(db);
  original.files.upsertFile({ id: file.id, sniffedType: file.mediaType, size: file.size });
  original.upsertConversation({
    userId: TEST_USER,
    ownerConversation: TEST_MAIN,
    id: "retry",
    kind: "session",
    cwd: "",
    title: "Retry setup",
    project,
    status: "failed",
    firstMessage: "Read the notes",
    firstFiles: [file],
  });
  original.markFirstUnsent("retry");
  original.close();

  const store = testStore(db);
  const messages: Command[] = [];
  const jobs: Promise<unknown>[] = [];
  const base = fakeSessionCtx(home, store);
  const ctx: SessionLifecycleContext = {
    ...base,
    trackJob: (job) => void jobs.push(job),
  };
  ctx.host.command = async (key, _id, command) => {
    messages.push(command);
    return { t: "ack", key, status: "accepted" };
  };
  try {
    await handleSetupAction(ctx, "retry", "retry");
    await Promise.all(jobs);
    assert.equal(store.conversation("retry")?.status, "ready", store.conversation("retry")?.error ?? "");
    assert.deepEqual(messages, [{ type: "prompt", message: "Read the notes", fileIds: [{ id: file.id, name: file.name }] }]);
  } finally {
    await ctx.prepare.close();
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("multi-folder sessions: worktrees side by side on one branch, per-folder setup in order with session env, lazy worktree, per-folder archive", async () => {
  const root = realpathSync(scratch("mf-session"));
  const home = testHome(root);
  const repoA = realpathSync(repoWithUpstream(scratch("mf-repo-a")));
  const repoB = realpathSync(repoWithUpstream(scratch("mf-repo-b")));
  const repoC = realpathSync(repoWithUpstream(scratch("mf-repo-c")));
  const docsRaw = join(root, "assets");
  mkdirSync(docsRaw);
  const docsDir = realpathSync(docsRaw);
  const order = join(root, "order.log");

  // Primary repoA, secondary repoB with a default worktree, repoC as reference, and a plain assets folder.
  const projectId = await saveProject(home, {
    userId: TEST_USER,
    title: "Product Suite",
    folders: [{ path: repoA }, { path: repoB, worktree: true }, { path: repoC }, { path: docsDir }],
  });
  const script = (tag: string) =>
    `#!/bin/bash\necho "${tag} wt=$GOOKO_WORKTREE main=$GOOKO_MAIN_CHECKOUT a=$GOOKO_DIR_REPO b=$GOOKO_DIR_REPO_2 c=$GOOKO_DIR_REPO_3 dir=$GOOKO_SESSION_DIR port=$GOOKO_PORT" >> "${order}"\n`;
  await saveProject(home, { userId: TEST_USER, id: projectId, setupScript: script("A") });
  await saveProject(home, { userId: TEST_USER, id: projectId, folder: repoB, setupScript: script("B") });
  await saveProject(home, { userId: TEST_USER, id: projectId, folder: repoC, setupFrom: repoB });
  await saveProject(home, { userId: TEST_USER, id: projectId, archiveScript: `#!/bin/bash\necho "archived $GOOKO_WORKTREE" >> "${order}"\n` });
  await saveProject(home, { userId: TEST_USER, id: projectId, folder: repoB, archiveFrom: repoA });
  const detail = getProjectDetail(home, projectId);
  assert.deepEqual(
    detail.folders.map((f) => [f.key, f.defaultWorktree]),
    [
      ["REPO", true],
      ["REPO_2", true],
      ["REPO_3", false],
      ["ASSETS", false],
    ],
  );

  const store = testStore(join(home.root, "gooko.db"));
  const project = loadProjects(home).find((p) => p.id === projectId)!;
  store.upsertConversation({
    userId: TEST_USER,
    ownerConversation: TEST_MAIN,
    id: "sess-1",
    kind: "session",
    cwd: "",
    title: "Cross-repo task",
    project: projectId,
    status: "preparing",
    extraDirs: [repoB, repoC, docsDir],
  });
  const ctx = fakeSessionCtx(home, store);
  await runSessionSetup(ctx, "sess-1", project, "cross-repo", { project: projectId, title: "Cross-repo task", origin: "owner", userId: TEST_USER }, [
    { repo: repoA, name: "repo", isPrimary: true, base: project.base },
    { repo: repoB, name: "repo", isPrimary: false, base: project.folders[1]?.base },
  ]);
  const row = store.conversation("sess-1")!;
  assert.equal(row.status, "ready", row.error ?? "");
  const sessionDir = join(project.worktrees, "cross-repo");
  assert.equal(row.sessionDir, sessionDir);
  assert.equal(row.cwd, join(sessionDir, "repo"));
  assert.ok(row.port && row.port >= 42_000);
  assert.deepEqual(
    row.workspaces.map((w) => [w.folder, w.path, w.branch, Boolean(w.primary)]),
    [
      ["REPO", join(sessionDir, "repo"), row.branch, true],
      ["REPO_2", join(sessionDir, "repo-2"), row.branch, false],
    ],
  );
  assert.deepEqual(row.extraDirs, [join(sessionDir, "repo-2"), repoC, docsDir]);
  // Secondary setup first, Primary last; each sees its own folder and where every folder is in this session.
  const lines = readFileSync(order, "utf8").trim().split("\n");
  const dirs = `a=${join(sessionDir, "repo")} b=${join(sessionDir, "repo-2")} c=${repoC} dir=${sessionDir} port=${row.port}`;
  assert.deepEqual(lines, [`B wt=${join(sessionDir, "repo-2")} main=${repoB} ${dirs}`, `A wt=${join(sessionDir, "repo")} main=${repoA} ${dirs}`]);
  // Folders are matched to workspaces by path: a stale key (folders reordered later) does not swap them.
  assert.equal(sessionEnv(project, { workspaces: [{ ...row.workspaces[1]!, folder: "REPO" }] }).GOOKO_DIR_REPO_2, join(sessionDir, "repo-2"));
  const progress = buildSetupProgress(ctx.setupTrackers, row, project);
  assert.deepEqual(
    progress?.steps.map((s) => [s.id, s.folder, s.state]),
    [
      ["fetch", undefined, "done"],
      ["worktree", undefined, "done"],
      ["setup", "repo", "done"],
      ["setup", "repo", "done"],
    ],
  );

  // The other worktree's AGENTS.md joins the prompt within the budget; skills come from the other folders.
  writeFileSync(join(sessionDir, "repo-2", "AGENTS.md"), "# B rules\n");
  mkdirSync(join(repoC, ".agents", "skills", "c-skill"), { recursive: true });
  const context = workspaceContext(row);
  assert.deepEqual(context.contextFiles, [{ path: join(sessionDir, "repo-2", "AGENTS.md"), content: "# B rules\n" }]);
  assert.deepEqual(context.skillDirs, [join(repoC, ".agents", "skills")]);
  assert.deepEqual(workspaceContext(row, 4).omitted, [join(sessionDir, "repo-2", "AGENTS.md")]);
  rmSync(join(sessionDir, "repo-2", "AGENTS.md"));

  // Lazily add a worktree for reference repoC: next to the others, on the session's branch, setup left to the agent.
  const added = await addSessionWorktree(ctx, "sess-1", { repo: repoC });
  assert.equal(added.workspace.path, join(sessionDir, "repo-3"));
  assert.equal(added.workspace.branch, row.branch);
  assert.equal(added.workspace.folder, "REPO_3");
  assert.ok(added.setupCommand?.includes(`GOOKO_WORKTREE=${join(sessionDir, "repo-3")}`));
  assert.equal(added.extraDirs.includes(repoC), false);
  assert.equal(added.extraDirs.includes(docsDir), true);
  await assert.rejects(addSessionWorktree(ctx, "sess-1", { repo: repoC }), zhError(/已经有独立 worktree/));
  await assert.rejects(addSessionWorktree(ctx, "sess-1", { repo: added.workspace.path }), zhError(/已经有独立 worktree/));

  // A commit made after the PR was (by the cache) merged: deleting branches must not lose it.
  git(join(sessionDir, "repo"), "commit", "-q", "--allow-empty", "-m", "after merge");
  store.prs.record(
    "sess-1",
    { number: 1, url: "https://github.com/o/r/pull/1", state: "MERGED", draft: false, headRef: row.branch!, headSha: "0".repeat(40) },
    "worked",
  );

  // Archive runs each folder's archive script (repoC has none) and removes the emptied session folder.
  writeFileSync(order, "");
  // The session's TMPDIR, with a throwaway script in it, goes with the session; Pi's session files next to it stay.
  mkdirSync(scratchDir(home, "sess-1"), { recursive: true });
  writeFileSync(join(scratchDir(home, "sess-1"), "probe.mjs"), "");
  const archived = await archiveSession(ctx, "sess-1", { deleteBranch: true });
  assert.equal(existsSync(scratchDir(home, "sess-1")), false);
  assert.ok(existsSync(join(home.sessionsDir, "sess-1")));
  assert.equal(archived.kept, false, archived.note);
  assert.ok(archived.note.includes(`local branch ${row.branch} deleted`), archived.note);
  assert.ok(archived.note.includes(`branch ${row.branch} is not merged`), archived.note);
  assert.ok(git(repoA, "rev-parse", "--verify", `refs/heads/${row.branch}`));
  assert.deepEqual(readFileSync(order, "utf8").trim().split("\n").sort(), [`archived ${join(sessionDir, "repo")}`, `archived ${join(sessionDir, "repo-2")}`]);
  assert.equal(existsSync(sessionDir), false);
});

test("graceful shutdown preserves an actionable follow-up for a cancelled delegated setup", async () => {
  const root = scratch("setup-shutdown");
  const home = testHome(root);
  const repo = repoWithUpstream(root);
  const marker = join(root, "started");
  const store = testStore(join(root, "app.sqlite"));
  const stop = new AbortController();
  const base = fakeSessionCtx(home, store);
  const ctx: SessionLifecycleContext = {
    ...base,
    stopSignal: stop.signal,
    noteTo(target, subject, message, options) {
      assert.equal(typeof options === "object" && options.wake, false, "do not wake the owner during shutdown");
      store.addNote(target, message, subject, typeof options === "object" ? options.priority : undefined);
    },
  };
  let setup: Promise<void> | undefined;
  try {
    const projectId = await saveProject(home, { userId: TEST_USER, path: repo, setupScript: `#!/bin/bash\ntouch "${marker}"\nexec sleep 30\n` });
    const project = loadProjects(home).find((p) => p.id === projectId)!;
    store.upsertConversation({
      userId: TEST_USER,
      id: "delegated",
      kind: "session",
      cwd: "",
      title: "Delegated setup",
      project: projectId,
      origin: "gooko",
      status: "preparing",
      followUp: true,
      ownerConversation: "assistant-owner",
    });
    setup = runSessionSetup(ctx, "delegated", project, "delegated", { project: projectId, title: "Delegated setup", origin: "gooko", userId: TEST_USER });
    await until(() => existsSync(marker), "the setup to start");

    stop.abort();
    ctx.setupTrackers.get("delegated")?.controller?.abort();
    await ctx.prepare.close();
    await setup;
    assert.equal(store.conversation("delegated")?.status, "failed");
    assert.deepEqual(store.pendingNoteSubjects("assistant-owner", { actionOnly: true }), ["delegated"]);
    assert.equal(store.conversation("delegated")?.followUp, false);
  } finally {
    await ctx.prepare.close();
    await setup;
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("session ports: the lowest free block per unarchived session, kept until it is archived", () => {
  const store = testStore(join(scratch("ports"), "gooko.db"));
  for (const id of ["a", "b", "c"]) store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id, kind: "session", cwd: "/tmp", title: id });
  assert.equal(store.sessionPort("a", 10), 42_000);
  assert.equal(store.sessionPort("b", 10), 42_010);
  assert.equal(store.sessionPort("a", 10), 42_000);
  store.setStatus("a", "archived");
  assert.equal(store.sessionPort("c", 10), 42_000);
});

test("long-term assistant dialog tools can browse, create, update, and remove multi-folder projects", async () => {
  const root = scratch("mf-dialog");
  const home = testHome(root);
  const repoA = realpathSync(repoWithUpstream(scratch("mf-dlg-a")));
  const repoB = realpathSync(repoWithUpstream(scratch("mf-dlg-b")));
  const docsRaw = join(root, "docs");
  mkdirSync(docsRaw);
  const docs = realpathSync(docsRaw);

  const store = testStore(join(home.root, "gooko.db"));
  store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "main", kind: "main", cwd: home.root, title: "Gooko" });
  const mainRow = store.conversation("main")!;

  const dialogCtx = {
    home,
    dir: home.root,
    store,
    host: { listChanged: () => undefined, isRunning: () => false, lastClient: () => undefined } as unknown as ConversationHost,
    browser: {} as never,
    computer: {} as never,
    macApps: {} as never,
    machines: {} as never,
    secrets: { setProjectGrants: () => [] } as never,
    scheduler: {} as never,
    activeRuns: new Map(),
    dreams: {} as never,
    onlineDevices: () => [],
    assistants: () => [],
    saveAssistant: async () => {
      throw new Error("unused");
    },
    deleteAssistant: async () => {
      throw new Error("unused");
    },
    routineTargetConversation: () => "main",
    noteTo: () => undefined,
    createSession: () => "s1",
    addSessionWorktree: async () => {
      throw new Error("unused");
    },
    cancelWarmRefill: async () => undefined,
    projectsChanged: () => undefined,
    scheduleWarmRefill: () => undefined,
    saveSchedule: () => {
      throw new Error("unused");
    },
    mcp: {} as never,
    jobs: {} as never,
    room: {} as never,
    tasks: {} as never,
  };

  // save_project (create new multi-folder project)
  const created = (await handleGookoDialog(dialogCtx, mainRow, "save_project", {
    title: "Assistant Managed",
    folders: [repoA, docs],
  })) as { id: string; created: boolean; folders: { path: string }[] };
  assert.equal(created.created, true);
  assert.equal(created.folders.length, 2);

  // save_project (update folders: promote docs to primary)
  const updated = (await handleGookoDialog(dialogCtx, mainRow, "save_project", {
    id: created.id,
    folders: [docs, repoA],
  })) as { changed: string[]; folders: { path: string; primary: boolean }[] };
  assert.ok(updated.changed.includes("folders"));
  assert.equal(updated.folders[0]?.path, docs);
  assert.equal(updated.folders[0]?.primary, true);

  // A new project's receipt is of the id the answer gives it, and says what of it is not as usual.
  const cardOf = (answer: unknown) => {
    const { content, details } = formatBridgeJson(answer);
    return receiptOf("save_project", {}, { text: content[0]!.text, details });
  };
  const unusual = await handleGookoDialog(dialogCtx, mainRow, "save_project", {
    title: "Unusual",
    folders: [{ path: repoB, base: "main" }],
    worktree: false,
    branch_prefix: "wip/",
  });
  const unusualId = (unusual as { id: string }).id;
  assert.deepEqual([cardOf(unusual)?.key, cardOf(unusual)?.target], [`project:${unusualId}`, unusualId]);
  assert.deepEqual(cardOf(unusual)?.changes, [
    { field: "folders", to: repoB },
    { field: "branchPrefix", to: "wip/" },
    { field: "worktree", to: "false" },
    { field: "base", to: "main" },
  ]);

  // The main folder is no Git repository: what is saved for the project's worktrees is a change all the same.
  const without = await handleGookoDialog(dialogCtx, mainRow, "save_project", { id: created.id, worktree: false });
  assert.deepEqual((without as { changed: string[] }).changed, ["worktree"]);
  assert.deepEqual(cardOf(without)?.changes, [{ field: "worktree", folder: "docs", from: "true", to: "false" }]);
  const same = await handleGookoDialog(dialogCtx, mainRow, "save_project", { id: created.id, worktree: false });
  assert.deepEqual((same as { changed: string[] }).changed, []);

  // A session reads and edits only its own project, and only its scripts, copied files, env and instructions.
  store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "s-own", kind: "session", cwd: repoA, title: "own", project: created.id });
  const sessionRow = store.conversation("s-own")!;
  const own = (await handleGookoDialog(dialogCtx, sessionRow, "get_project", {})) as { id: string };
  assert.equal(own.id, created.id);
  await assert.rejects(handleGookoDialog(dialogCtx, sessionRow, "get_project", { id: "other" }), zhError(/自己所在的项目/));
  await assert.rejects(handleGookoDialog(dialogCtx, sessionRow, "save_project", { folders: [repoA] }), /folders/);
  const edited = (await handleGookoDialog(dialogCtx, sessionRow, "save_project", {
    folder: repoA,
    setup_script: "#!/bin/bash\necho ok\n",
    env_set: { FOO: "1" },
  })) as { changed: string[] };
  assert.deepEqual(edited.changed.sort(), ["env", "setupScript"]);
  // The person's card over the receipt names the variables, and never says a value.
  const changesOf = (answer: unknown) => (answer as { for_person: { changes: unknown[] } }).for_person.changes;
  assert.deepEqual(changesOf(edited), [
    { field: "setupScript", folder: basename(repoA), to: "#!/bin/bash\necho ok" },
    { field: "env", to: "FOO" },
  ]);
  const revalued = await handleGookoDialog(dialogCtx, sessionRow, "save_project", { env_set: { FOO: "value-2", BAR: "value-3" } });
  assert.deepEqual(changesOf(revalued), [
    { field: "env", to: "BAR\nFOO", pieces: [{ added: "BAR" }] },
    { field: "envValues", to: "FOO" },
  ]);

  // A short script comes with its text; of a long one the agent gets the file to read, not the text, after a save neither.
  const long = `#!/bin/bash\n${"echo a long setup step\n".repeat(100)}`;
  type Script = { path: string; lines: number; content?: string };
  type Answer = { folders: { path: string; scripts: { setup?: Script; archive?: Script } }[] };
  const setupIn = (answer: unknown) => (answer as Answer).folders.find((folder) => folder.path === repoA)!.scripts;
  const short = setupIn(await handleGookoDialog(dialogCtx, sessionRow, "get_project", {}));
  assert.deepEqual([short.setup?.content, short.setup?.lines, short.archive], ["#!/bin/bash\necho ok\n", 2, undefined]);
  const saved = await handleGookoDialog(dialogCtx, sessionRow, "save_project", { folder: repoA, setup_script: long });
  const read = await handleGookoDialog(dialogCtx, sessionRow, "get_project", {});
  for (const answer of [saved, read]) {
    // As the agent gets it: the card over the person's receipt does have the text.
    assert.doesNotMatch(formatBridgeJson(answer).content[0]!.text, /long setup step/);
    const { setup } = setupIn(answer);
    assert.equal(setup?.lines, 101);
    assert.equal(readFileSync(setup.path, "utf8"), long);
  }
  await assert.rejects(handleGookoDialog(dialogCtx, sessionRow, "create_task", {}), /only for Gooko's assistants/);
});
