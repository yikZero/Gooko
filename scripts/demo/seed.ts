// Writes the demo's story (story.ts) into a Gooko home of its own: the database, the assistants, their memories, the
// projects with real Git repositories and worktrees, skills, routines with 30-day run history, 7-day usage across
// people, and what `gh` is to answer. It uses the server's own functions, so the demo keeps up with how Gooko stores things.
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Cron } from "croner";
import { commitsSettled, saveAssistant, saveUserContext } from "../../src/assistant.ts";
import { resolveAvatarInput, syncAvatarRef } from "../../src/avatar-store.ts";
import { extractEntryFileTargets, scanEntryFilesSync } from "../../src/files/scan-queue.ts";
import { memberMessage } from "../../src/gooko/dialog-access.ts";
import { saveIdentity } from "../../src/gooko/identity.ts";
import { ensurePersonPiDir } from "../../src/gooko/person.ts";
import { gookoHome, prepareHome } from "../../src/home.ts";
import { pick } from "../../src/local-text.ts";
import { saveMcpServer } from "../../src/mcp/config.ts";
import { effectiveMcp } from "../../src/mcp/layers.ts";
import { mainOf } from "../../src/people.ts";
import { projectCommitsSettled, saveProject } from "../../src/projects.ts";
import { BUILTIN_SCHEDULES } from "../../src/routines/builtins.ts";
import { DEFAULT_TIMEZONE } from "../../src/routines/cron.ts";
import { validateScheduleInput } from "../../src/routines/scheduler.ts";
import { notesHeadline } from "../../src/sessions/news.ts";
import { runResultCard, settledReport } from "../../src/sessions/result-cards.ts";
import { savePersonSettings, saveSettings } from "../../src/settings.ts";
import { extractAskQuestionsFromCall } from "../../src/shared/ask-questions.ts";
import { NOTES_TITLE, notesPath } from "../../src/shared/memory-notes.ts";
import { FOR_PERSON, type ReceiptChange } from "../../src/shared/receipts.ts";
import { saveSkill } from "../../src/skills.ts";
import { type NoteDetails, Store } from "../../src/store.ts";
import { DAY_FMT } from "../../src/store-format.ts";
import { TaskStore } from "../../src/tasks/store.ts";
import { SecretVaults } from "../../src/vault/vaults.ts";
import { CONVERSATION_HEADER } from "./model.ts";
import { type DemoLanguage, type DemoMemoryNote, FILES, type Line, MORNING_BRIEF, type Story } from "./story.ts";

const MODEL = "anthropic/claude-sonnet-5-5";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const here = dirname(fileURLToPath(import.meta.url));

/** Where one language's demo lives. Everything it writes is under `root`. */
export const demoPlaces = (root: string) => ({
  root,
  /** GOOKO_HOME. */
  home: join(root, "gooko"),
  /** The made-up person's home folder: HOME of the demo's server. */
  user: join(root, "alice"),
  bin: join(root, "bin"),
  /** The desktop app's profile. */
  window: join(root, "window"),
});

type Entry = { readonly id: string } & Record<string, unknown>;

const msgUsage = { input: 1200, output: 300, cacheRead: 0, cacheWrite: 0, totalTokens: 1500, cost: { total: 0.008 } };

/** Formats `memory/conversation-notes.md` grouped by YYYY-MM-DD, attaching real `[#seq]` message links when tagged. */
function formatConversationNotes(notes: readonly DemoMemoryNote[], tags: ReadonlyMap<string, number>, now: number): string {
  const byDay = new Map<string, string[]>();
  for (const note of [...notes].sort((a, b) => b.daysAgo - a.daysAgo)) {
    const day = DAY_FMT.format(new Date(now - note.daysAgo * DAY));
    const seq = note.sourceTag ? tags.get(note.sourceTag) : undefined;
    const line = seq ? `- ${note.text} [#${seq}]` : `- ${note.text}`;
    const list = byDay.get(day) ?? [];
    list.push(line);
    byDay.set(day, list);
  }
  const sections = [...byDay.entries()].map(([day, lines]) => `## ${day}\n\n${lines.join("\n")}`);
  return `${NOTES_TITLE}\n\n${sections.join("\n\n")}\n`;
}

export async function seedDemo(root: string, story: Story, language: DemoLanguage, modelUrl: string): Promise<{ readonly token: string }> {
  const places = demoPlaces(root);
  const code = join(places.user, "Code");
  for (const dir of [code, places.bin, places.window]) mkdirSync(dir, { recursive: true });

  // No request leaves this computer: Git may not use the network, and `gh` is the demo's own.
  writeFileSync(
    join(places.user, ".gitconfig"),
    '[user]\n\tname = Alice\n\temail = alice@example.com\n[protocol "https"]\n\tallow = never\n[protocol "ssh"]\n\tallow = never\n',
  );
  const gh = join(places.bin, "gh");
  writeFileSync(gh, `#!/bin/sh\nexec "${process.execPath}" "${join(here, "gh.mjs")}" "${join(root, "prs.json")}" "$@"\n`);
  chmodSync(gh, 0o755);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, env: { PATH: process.env.PATH, HOME: places.user, GIT_CONFIG_NOSYSTEM: "1" }, encoding: "utf8" }).trim();

  const home = gookoHome({ GOOKO_HOME: places.home });
  prepareHome(home);
  const anthropic = { baseUrl: modelUrl, apiKey: "demo", headers: { [CONVERSATION_HEADER]: "$GOOKO_CONVERSATION" } };
  writeFileSync(join(home.piDir, "models.json"), JSON.stringify({ providers: { anthropic } }));
  const worktrees = join(home.root, "worktrees");
  saveSettings(home, { model: MODEL, worktreeRoot: worktrees, branchPrefix: "alice/", memoryCapture: { enabled: false }, memoryDream: { enabled: false } });

  const store = new Store(join(home.root, "server", "app.sqlite"));
  const { db } = store.files;
  const now = Date.now();
  const owner = store.accounts.owner().id;
  store.accounts.renameUser(owner, story.person);
  savePersonSettings(home, owner, {
    replyLanguage: story.replyLanguage,
    quietHours: { enabled: true, start: "23:00", end: "07:30" },
    autoFollowPrs: true,
    dictationCorrections: story.dictationCorrections,
  });
  saveUserContext(home, owner, story.about);
  // Next to nothing is kept as it was: the demo's conversations are short, and one that says it is long is to be tidied up.
  writeFileSync(join(ensurePersonPiDir(home, owner), "settings.json"), JSON.stringify({ compaction: { keepRecentTokens: 1 } }));
  const main = mainOf(owner);
  // Gooko's own working folder, where the apps may open files from.
  const files = join(home.root, "users", owner, "gooko");
  mkdirSync(files, { recursive: true });
  for (const from of ["shared", language]) cpSync(join(here, "files", from), files, { recursive: true });

  // The other person here: a member with a phone and their own private Gooko conversation (for Usage share).
  const partner = store.accounts.createMember(story.partner.name).id;
  store.redeemPairingCode(store.createPairingCode(partner), story.partner.device);
  saveIdentity(home, partner, { name: story.partner.gooko });
  const partnerMain = mainOf(partner);
  const partnerFiles = join(home.root, "users", partner, "gooko");
  mkdirSync(partnerFiles, { recursive: true });
  store.upsertConversation({ id: partnerMain, kind: "main", cwd: partnerFiles, title: story.partner.gooko, userId: partner, ownerConversation: partnerMain });

  // Projects: a repository each, its `main` also what `origin/main` points at.
  const projects = new Map<string, { readonly id: string; readonly repo: string }>();
  for (const project of story.projects) {
    const repo = join(code, project.id);
    mkdirSync(repo, { recursive: true });
    git(repo, "init", "-q", "-b", "main");
    for (const [path, text] of Object.entries(project.files)) {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), text);
    }
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "init");
    git(repo, "remote", "add", "origin", `https://github.com/acme/${project.id}.git`);
    git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    projects.set(project.id, { id: await saveProject(home, { userId: owner, title: project.title, folders: [repo] }), repo });
  }

  // Create specialists first so routines can point at their real assistant IDs.
  const assistantsByKey = new Map<string, { readonly id: string; readonly conversationId: string; readonly dir: string }>();
  for (const spec of story.assistants) {
    const avatar = (await resolveAvatarInput(home, store, owner, { kind: "family", id: spec.avatar }, "assistant"))!;
    const look = { avatar, ...(spec.color ? { color: spec.color } : {}) };
    const { assistant: made, dir } = saveAssistant(home, {
      userId: owner,
      name: spec.name,
      description: spec.description,
      soul: spec.soul,
      ...(spec.model ? { model: spec.model } : {}),
      ...(spec.thinking ? { thinking: spec.thinking } : {}),
      ...look,
    });
    store.upsertConversation({
      id: made.conversationId,
      kind: "assistant",
      cwd: dir,
      title: spec.name,
      userId: owner,
      ownerConversation: made.conversationId,
      ...(spec.model ? { model: spec.model } : {}),
      ...(spec.thinking ? { thinking: spec.thinking } : {}),
    });
    syncAvatarRef(home, store, made.conversationId, avatar);
    assistantsByKey.set(spec.key, { id: made.id, conversationId: made.conversationId, dir });
  }

  // Until a person puts them in an order, the iPhone lists them by who wrote last and the Mac does not.
  savePersonSettings(home, owner, { assistantOrder: [main, ...[...assistantsByKey.values()].map(({ conversationId }) => conversationId)] });

  const brief = BUILTIN_SCHEDULES.find((routine) => routine.id === MORNING_BRIEF)!;
  const routines = [
    {
      ...brief,
      name: pick(brief.name, language),
      description: pick(brief.description, language),
      cronExpr: brief.cronExpr!,
      kind: "cron" as const,
      enabled: true,
      delivery: "findings" as const,
      assistant: undefined as string | undefined,
      project: undefined as string | undefined,
      runInHours: undefined as number | undefined,
      untilInDays: undefined as number | undefined,
      ranDaysAgo: undefined as number | undefined,
      runSummaries: story.morningBriefRuns,
      errorDaysAgo: undefined as number | undefined,
      errorSummary: undefined as string | undefined,
    },
    ...story.routines.map((routine) => ({
      ...routine,
      builtin: undefined,
      kind: routine.kind ?? ("cron" as const),
      enabled: routine.enabled ?? true,
      delivery: routine.delivery ?? ("conversation" as const),
      assistant: routine.assistant ? assistantsByKey.get(routine.assistant)?.id : undefined,
      project: routine.project ? projects.get(routine.project)?.id : undefined,
    })),
  ];
  /** When a routine last ran before `before`. */
  const lastRun = (cronExpr: string, before: number) =>
    new Cron(cronExpr, { timezone: DEFAULT_TIMEZONE, paused: true }).previousRuns(1, new Date(before))[0]!.getTime();

  let count = 0;
  const message = (at: number, value: Record<string, unknown>, extra?: Record<string, unknown>): Entry => ({
    id: `demo${++count}`,
    type: "message",
    timestamp: new Date(at).toISOString(),
    message: value,
    ...(extra ?? {}),
  });
  const assistant = (at: number, content: readonly unknown[], stopReason: "stop" | "toolUse" | "error", errorMessage?: string): Entry =>
    message(at, { role: "assistant", content, stopReason, errorMessage, usage: msgUsage, model: MODEL.split("/")[1], provider: "anthropic" });
  const result = (at: number, toolCallId: string, toolName: string, text: string, changes?: readonly ReceiptChange[]): Entry =>
    message(at, {
      role: "toolResult",
      toolCallId,
      toolName,
      content: [{ type: "text", text }],
      isError: false,
      ...(changes?.length ? { details: { [FOR_PERSON]: { changes } } } : {}),
    });
  const custom = (at: number, customType: string, content: string, details: Record<string, unknown>): Entry => ({
    id: `demo${++count}`,
    type: "custom_message",
    customType,
    timestamp: new Date(at).toISOString(),
    content,
    display: true,
    details,
  });

  /** Writes a conversation's lines and returns a map of `tag` -> stored `seq` (for quotes and `[#seq]` memory links). */
  const write = (conversation: string, lines: readonly Line[]): Map<string, number> => {
    let at = now - 60 * MINUTE;
    const tags = new Map<string, number>();
    const toolDurations = new Map<string, number>();
    const nextSeq = () => store.lastSeq(conversation) + 1;

    for (let index = 0; index < lines.length; index++) {
      const written = lines[index]!;
      const line = JSON.parse(JSON.stringify(written).replaceAll(FILES, files)) as Line;
      at = line.minutesAgo === undefined ? at + 6_000 : now - line.minutesAgo * MINUTE;
      const notes = (text: string, details: Record<string, unknown>) =>
        custom(at, "gooko-notes", `[Gooko notes]\n${text}`, { mode: "wake", noteIds: [1], ...details });
      const headed = (text: string, details: NoteDetails) => notes(text, { ...notesHeadline([{ text, details }]) });

      let batch: Entry[] = [];
      if ("user" in line) {
        if (line.quote) {
          const targetSeq = tags.get(line.quote.target);
          const key = `demo-cmd-${++count}`;
          const quote = { text: line.quote.text, ...(targetSeq ? { seq: targetSeq } : {}) };
          store.recordCommand(key, conversation, { type: "prompt", message: line.user, quote }, { origin: "owner", intent: "chat" });
          store.setCommandState(key, "delivered");
          batch = [message(at, { role: "user", content: [{ type: "text", text: line.user }] }, { sentAs: key })];
        } else {
          batch = [message(at, { role: "user", content: [{ type: "text", text: line.user }] })];
        }
      } else if ("routine" in line) {
        const found = routines.find((routine) => routine.id === line.routine)!;
        const next = lines.slice(index + 1).find((later) => later.minutesAgo !== undefined)?.minutesAgo ?? 0;
        if (found.cronExpr) at = lastRun(found.cronExpr, now - next * MINUTE);
        batch = [
          found.delivery === "conversation"
            ? custom(at, "gooko-routine-result", `Routine result: ${found.name}\n\n${line.says}`, { name: found.name })
            : headed(line.says, { kind: "routine", routine: found.name }),
        ];
      } else if ("fromPartner" in line) {
        const { name: person, gooko } = story.partner;
        batch = [headed(memberMessage(person, gooko, line.fromPartner), { kind: "member", person, assistant: gooko })];
      } else if ("card" in line) {
        const runs = [line.card].flat().map((id) => {
          // Finds the pictures it names, as the server has done by the time it reports.
          for (const { entryId, entry } of store.entriesAfter(id, 0)) scanEntryFilesSync(home, store, db, id, entryId, extractEntryFileTargets(entry));
          return settledReport(store, store.conversation(id)!, { fromSeq: 0, aborted: false }, false, "session").details;
        });
        batch = [notes(runs.map((run) => run.title).join("\n"), { cards: runs.map((run) => runResultCard(store, run, at)) })];
      } else if ("tool" in line) {
        const call = `call${++count}`;
        const thinkMs = (line.thinkSeconds ?? (line.thinking ? 4 : 0)) * 1000;
        const started = at + thinkMs;
        const durMs = (line.seconds ?? 2) * 1000;
        at = started + durMs;
        toolDurations.set(call, durMs);
        const content: unknown[] = [
          ...(line.thinking ? [{ type: "thinking", thinking: line.thinking }] : []),
          ...(line.says ? [{ type: "text", text: line.says }] : []),
          { type: "toolCall", id: call, name: line.tool, arguments: line.args },
        ];
        batch = [assistant(started, content, "toolUse"), result(at, call, line.tool, line.result, line.changes)];
      } else {
        const call = `call${++count}`;
        const thinkMs = (line.thinkSeconds ?? (line.thinking ? 5 : 0)) * 1000;
        at += thinkMs;
        const content: unknown[] = [...(line.thinking ? [{ type: "thinking", thinking: line.thinking }] : []), { type: "text", text: line.reply }];
        if (!line.todo && !line.next) {
          batch = [assistant(at, content, line.error ? "error" : "stop", line.error)];
        } else {
          const wrapUp = { ...(line.todo ? { todo: line.todo } : {}), replies: (line.next ?? []).map((label) => ({ label })) };
          batch = [
            assistant(at - 2_000, [{ type: "toolCall", id: call, name: "wrap_up", arguments: wrapUp }], "toolUse"),
            result(at - 1_500, call, "wrap_up", "ok"),
            assistant(at, content, "stop"),
          ];
        }
      }

      const firstSeq = nextSeq();
      store.appendEntries(conversation, batch, undefined, toolDurations);
      if (line.tag) tags.set(line.tag, firstSeq + batch.length - 1);
    }
    return tags;
  };

  store.upsertConversation({ id: main, kind: "main", cwd: files, title: "Gooko", userId: owner, ownerConversation: main });

  const pullRequests: unknown[] = [];
  const tasks = new TaskStore(db);
  for (const session of story.sessions) {
    const project = session.project ? projects.get(session.project) : undefined;
    let cwd = project?.repo ?? files;
    if (project && session.branch) {
      cwd = join(worktrees, project.id, session.id);
      git(project.repo, "worktree", "add", "-q", "-b", session.branch, cwd, "origin/main");
      for (const [path, text] of Object.entries(session.changes ?? {})) {
        mkdirSync(dirname(join(cwd, path)), { recursive: true });
        writeFileSync(join(cwd, path), text);
      }
      if (session.commit) {
        git(cwd, "add", "-A");
        git(cwd, "commit", "-qm", session.commit);
        for (const message of session.laterCommits ?? []) git(cwd, "commit", "-q", "--allow-empty", "-m", message);
      }
    }
    store.upsertConversation({
      id: session.id,
      kind: "session",
      cwd,
      title: session.title,
      userId: owner,
      ownerConversation: main,
      model: MODEL,
      ...(project ? { project: project.id } : {}),
      ...(project && session.branch
        ? {
            branch: session.branch,
            base: "origin/main",
            workspaces: [
              { repo: project.repo, name: session.project!, path: cwd, git: true, worktree: true, branch: session.branch, base: "origin/main", primary: true },
            ],
          }
        : {}),
    });
    write(session.id, session.lines ?? []);
    db.prepare("UPDATE conversations SET created_at = ?, moved_at = ? WHERE id = ?").run(
      now - session.createdMinutesAgo * MINUTE,
      now - session.createdMinutesAgo * MINUTE,
      session.id,
    );
    store.setUnread(session.id, session.unread ?? false);
    const repliedAt = now - (session.lines?.findLast((line) => line.minutesAgo !== undefined)?.minutesAgo ?? 0) * MINUTE;
    const { summary, needsText, doneMinutesAgo, doneNote, laterDays, laterNote } = session.task ?? {};
    if (summary) tasks.update(session.id, { summary }, repliedAt);
    if (needsText) tasks.update(session.id, { needsKind: "review", needsText, markedBy: "session" }, repliedAt);
    if (doneMinutesAgo) tasks.update(session.id, { doneAt: now - doneMinutesAgo * MINUTE, doneBy: "person", doneNote: doneNote ?? null }, now);
    if (laterDays) tasks.update(session.id, { parkedAt: now, parkUntil: now + laterDays * 24 * 60 * MINUTE, parkNote: laterNote ?? null }, now);
    if (session.questions) {
      const id = `ask-${session.id}`;
      const call = { id, name: "ask_user", arguments: { questions: session.questions } };
      const at = repliedAt + MINUTE;
      store.appendEntries(session.id, [
        assistant(at, [{ type: "toolCall", ...call }], "toolUse"),
        result(at + 1000, id, "ask_user", '{"status":"awaiting_owner_response"}'),
      ]);
      store.attention.open({
        id,
        conversationId: session.id,
        kind: "question",
        payload: { callId: id, questions: extractAskQuestionsFromCall(call) },
      });
    }
    for (const [index, { number, checks, state = "OPEN", branch = session.branch, title = session.commit!, says }] of (session.prs ?? []).entries()) {
      const at = new Date(now - (20 - index) * MINUTE).toISOString();
      if (branch !== session.branch) {
        git(cwd, "checkout", "-q", "-b", branch!);
        git(cwd, "commit", "-q", "--allow-empty", "-m", title);
      }
      git(cwd, "update-ref", `refs/remotes/origin/${branch}`, "HEAD");
      pullRequests.push({
        number,
        url: `https://github.com/acme/${session.project}/pull/${number}`,
        title,
        state,
        ...(state === "MERGED" ? { mergedAt: at, closedAt: at } : {}),
        isDraft: false,
        baseRefName: "main",
        headRefName: branch,
        headRepositoryOwner: { login: "acme" },
        mergeable: "MERGEABLE",
        mergeStateStatus: "CLEAN",
        reviewDecision: "",
        viewerPermission: "ADMIN",
        ...says,
        author: { login: "alice" },
        createdAt: at,
        headRefOid: git(cwd, "rev-parse", "HEAD"),
        additions: 21,
        deletions: 1,
        comments: [],
        statusCheckRollup: Object.entries(checks).map(([name, status]) => ({
          __typename: "CheckRun",
          name,
          status: status === "pending" ? "IN_PROGRESS" : "COMPLETED",
          conclusion: { pass: "SUCCESS", fail: "FAILURE", pending: null }[status],
          startedAt: at,
        })),
      });
    }
  }
  writeFileSync(join(root, "prs.json"), JSON.stringify(pullRequests));

  const mainTags = write(main, story.main);
  if (story.mainNotes.length > 0) {
    mkdirSync(join(files, "memory"), { recursive: true });
    writeFileSync(notesPath(files), formatConversationNotes(story.mainNotes, mainTags, now));
  }

  for (const spec of story.assistants) {
    const made = assistantsByKey.get(spec.key)!;
    const tags = write(made.conversationId, spec.lines);
    store.setUnread(made.conversationId, spec.unread ?? false);
    const memDir = join(made.dir, "memory");
    mkdirSync(memDir, { recursive: true });
    for (const [name, body] of Object.entries(spec.memoryFiles ?? {})) {
      writeFileSync(join(memDir, name), body);
    }
    if (spec.memoryNotes?.length) {
      writeFileSync(notesPath(made.dir), formatConversationNotes(spec.memoryNotes, tags, now));
    }
  }

  // Routines and 30-day run history (powers Settings → Schedules and the assistant side panels).
  const thirtyDaysAgo = now - 29 * DAY;
  for (const routine of routines) {
    const { builtin } = routine;
    const runAt =
      routine.kind === "once" || routine.kind === "watch"
        ? routine.runInHours !== undefined
          ? now + routine.runInHours * HOUR
          : now - (routine.ranDaysAgo ?? 2) * DAY
        : undefined;
    const untilAt = routine.kind === "watch" && runAt !== undefined ? runAt + (routine.untilInDays ?? 5) * DAY : undefined;
    store.upsertSchedule({
      ...validateScheduleInput(
        {
          id: routine.id,
          userId: owner,
          name: routine.name,
          description: routine.description,
          enabled: routine.enabled,
          kind: routine.kind,
          cronExpr: routine.cronExpr,
          runAt,
          ...(untilAt !== undefined ? { untilAt } : {}),
          prompt: routine.prompt,
          delivery: routine.delivery,
          assistant: routine.assistant,
          project: routine.project,
        },
        now,
      ),
      ...(builtin ? { builtin } : {}),
    });

    const summaries = routine.runSummaries ?? [];
    if (routine.kind === "cron" && routine.cronExpr) {
      const slots = new Cron(routine.cronExpr, { timezone: DEFAULT_TIMEZONE, paused: true })
        .previousRuns(30, new Date(now))
        .map((date) => date.getTime())
        .filter((at) => at >= thirtyDaysAgo && at < now - 5 * MINUTE)
        .reverse();
      const keptSlots = routine.enabled ? slots : slots.slice(0, Math.min(2, slots.length));
      const errorDay = routine.errorDaysAgo !== undefined ? DAY_FMT.format(new Date(now - routine.errorDaysAgo * DAY)) : undefined;
      let latest: { at: number; status: "ok" | "error"; summary: string } | undefined;
      for (const [idx, startedAt] of keptSlots.entries()) {
        const isError = errorDay !== undefined && DAY_FMT.format(new Date(startedAt)) === errorDay;
        const status = isError ? "error" : "ok";
        const summary = isError ? (routine.errorSummary ?? "Timed out") : (summaries[idx % Math.max(1, summaries.length)] ?? "");
        const runId = store.insertScheduleRun(routine.id, startedAt, { scheduledAt: startedAt });
        store.finishScheduleRun(runId, {
          finishedAt: startedAt + (18 + (idx % 4) * 7) * 1000,
          status,
          summary,
          notified: routine.id === MORNING_BRIEF || routine.id === "beta-feedback" || isError,
        });
        latest = { at: startedAt, status, summary };
      }
      if (latest) {
        store.updateScheduleAfterRun(routine.id, { lastRunAt: latest.at, lastStatus: latest.status, lastSummary: latest.summary });
      }
    } else if (routine.kind === "once" && !routine.enabled && runAt !== undefined) {
      const summary = summaries[0] ?? "";
      const runId = store.insertScheduleRun(routine.id, runAt, { scheduledAt: runAt });
      store.finishScheduleRun(runId, { finishedAt: runAt + 24_000, status: "ok", summary, notified: true });
      store.updateScheduleAfterRun(routine.id, { enabled: false, nextRunAt: null, lastRunAt: runAt, lastStatus: "ok", lastSummary: summary });
    }
  }

  for (const { project, ...suggestion } of story.suggestions) {
    store.suggestions.suggest({
      ...suggestion,
      userId: owner,
      list: main,
      sourceKind: "routine",
      routineId: MORNING_BRIEF,
      ...(project ? { projectId: projects.get(project)!.id } : {}),
    });
  }

  // Skills across shared, assistant, and project scopes (Settings → Skills).
  for (const skill of story.skills) {
    saveSkill(home, files, {
      scope: skill.scope,
      ...(skill.project ? { project: projects.get(skill.project)!.id } : {}),
      name: skill.name,
      description: skill.description,
      body: skill.body,
    });
  }

  // Seven-day token and cost curve across Alice and Ben (Settings → Usage).
  const todayLocal = new Date(now);
  const dayNoon = (daysAgo: number) =>
    daysAgo === 0 ? now - 1_000 : new Date(todayLocal.getFullYear(), todayLocal.getMonth(), todayLocal.getDate() - daysAgo, 12, 0, 0).getTime();
  const usageEntry = (at: number, tokens: number, cost: number): Entry => ({
    id: `demo${++count}`,
    type: "usage",
    timestamp: new Date(at).toISOString(),
    usage: { totalTokens: tokens, cost: { total: cost } },
  });
  store.appendEntries(
    main,
    story.usage.map((d) => usageEntry(dayNoon(d.daysAgo), d.ownerTokens, d.ownerCost)),
  );
  store.appendEntries(
    partnerMain,
    story.usage.map((d) => usageEntry(dayNoon(d.daysAgo), d.partnerTokens, d.partnerCost)),
  );

  // Saved secrets in the demo's isolated vault and project grants (Settings → Secrets).
  const vaults = new SecretVaults(home, store);
  const ownerVault = vaults.for(owner);
  for (const secret of story.secrets) {
    ownerVault.savePermanent({
      name: secret.name,
      value: `demo-${secret.name.toLowerCase()}`,
      label: secret.label,
      ...(secret.note ? { note: secret.note } : {}),
    });
    if (secret.project) {
      const projectId = projects.get(secret.project)?.id;
      if (projectId) ownerVault.grantProject(projectId, secret.name);
    }
  }
  vaults.dispose();

  // Example MCP integrations (disabled so the offline demo never reaches the network; Settings → Integrations).
  const mcpPlace = effectiveMcp(home, owner);
  for (const server of story.mcp) {
    saveMcpServer(mcpPlace, {
      name: server.name,
      transport: "http",
      url: server.url,
      description: server.description,
      exposure: server.exposure ?? "deferred",
      enabled: false,
    });
  }

  // Pair Alice's iPhone as the demo token's device so Settings → Devices shows her MacBook + iPhone cleanly.
  const { token } = store.registerDevice(story.mobileDevice);
  store.close();
  await Promise.all([commitsSettled(), projectCommitsSettled()]);
  return { token };
}
