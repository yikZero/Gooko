// What a wake-up says (src/shared/system-trigger.ts): the line every app shows for it and what opens under it, from
// what was recorded of it, and what several say together at the head of one turn.
import assert from "node:assert/strict";
import { test } from "node:test";
import { extractSearchIndexFields } from "../apps/desktop/electron/history-search.ts";
import type { InputDetails, JobOutcomeDetail, ProjectedEntry, RunResultCard } from "../src/protocol.ts";
import { joinTriggerLines, lineFailed, resultsLine, systemTriggerOf, type TriggerLine, waitingTrigger } from "../src/shared/system-trigger.ts";
import { lastTurnStart, tallyEntries } from "../src/shared/turn-tally.ts";

const job = (over: Partial<JobOutcomeDetail> = {}): JobOutcomeDetail => ({
  id: "job_1",
  description: "Run tests",
  outcome: "exited with code 0",
  exitCode: 0,
  failed: false,
  ...over,
});
const jobs = (...list: JobOutcomeDetail[]): InputDetails => ({ kind: "job", jobs: list, failed: list.some((one) => one.failed) });
const pr = (prNumbers: number[], summaryBody = ""): InputDetails => ({
  kind: "pr_follow",
  prNumbers,
  failedChecks: 0,
  hasConflict: false,
  commentCount: 0,
  summaryBody,
});
const lineOf = (details: InputDetails) => systemTriggerOf({ name: "Name", details, text: "raw" }).line;

test("a command that ended says its name, and how it failed when it did", () => {
  assert.deepEqual(lineOf(jobs(job())), { label: "job", name: "Run tests" });
  assert.deepEqual(lineOf(jobs(job({ exitCode: 2, failed: true }))), { label: "job", name: "Run tests", code: 2, failed: true });
  // Timed out: there is no code to name.
  assert.deepEqual(lineOf(jobs(job({ exitCode: undefined, failed: true }))), { label: "job", name: "Run tests", failed: true });
  assert.deepEqual(lineOf(jobs(job(), job({ exitCode: 1, failed: true }))), { label: "jobs", count: 2, failed: true });
});

test("a PR's, a task's and a secret's line name it, or count several", () => {
  assert.deepEqual(lineOf(pr([42])), { label: "pr", number: 42 });
  assert.deepEqual(lineOf(pr([42, 43])), { label: "prs", count: 2 });
  assert.deepEqual(lineOf({ kind: "handover", title: "Compare prices", project: "acme-app" }), {
    label: "handover",
    name: "Compare prices",
    project: "acme-app",
  });
  const secret = (action: "authorized" | "cancelled") => ({ name: "NPM_TOKEN", action });
  assert.deepEqual(lineOf({ kind: "secret_resume", items: [secret("authorized")] }), { label: "secret", name: "NPM_TOKEN" });
  assert.deepEqual(lineOf({ kind: "secret_resume", items: [secret("cancelled")] }), { label: "secret_cancelled", name: "NPM_TOKEN" });
  assert.deepEqual(lineOf({ kind: "secret_resume", items: [secret("authorized"), secret("cancelled")] }), { label: "secrets", count: 2 });
});

test("a long name is cut to one line without splitting a character", () => {
  const line = lineOf(jobs(job({ description: `${"x".repeat(34)}🎉\n and more` })));
  assert.deepEqual(line, { label: "job", name: `${"x".repeat(34)}…` });
});

test("what opens under a line is the part for the person, and nothing when the line says it all", () => {
  assert.equal(systemTriggerOf({ details: pr([42], "PR #42: lint fails"), text: "Use the pr-feedback skill." }).body, "PR #42: lint fails");
  assert.equal(systemTriggerOf({ details: { kind: "handover", title: "Compare prices" }, text: "Task task_1 is yours" }).body, "");
  assert.equal(systemTriggerOf({ details: { kind: "handover", title: " " }, text: "A task is yours" }).body, "A task is yours");
});

test("one stored before its details were recorded still says what kind it is, and opens on its text", () => {
  assert.deepEqual(systemTriggerOf({ intent: "job", name: "Background command", text: " It ended. " }), { line: { label: "job" }, body: "It ended." });
  assert.deepEqual(systemTriggerOf({ intent: "pr_follow", name: "PR follow-up", text: "x" }).line, { label: "pr" });
  assert.deepEqual(systemTriggerOf({ intent: "secret_resume", name: "Secret", text: "x" }).line, { label: "named", name: "Secret" });
});

test("a waiting message is a trigger when Gooko sent it, not when a person or an assistant did", () => {
  const sender = { id: "jobs", conversationId: "main", name: "Background command" };
  assert.deepEqual(waitingTrigger({ sender: { ...sender, kind: "system" }, intent: "job", details: jobs(job()), text: "raw" })?.line, {
    label: "job",
    name: "Run tests",
  });
  assert.deepEqual(waitingTrigger({ sender: { ...sender, kind: "system", name: "Notes" }, intent: "notes_wake", text: "raw" })?.line, {
    label: "named",
    name: "Notes",
  });
  assert.deepEqual(waitingTrigger({ sender: { ...sender, kind: "assistant" }, intent: "peer", text: "Look" }), undefined);
  assert.deepEqual(waitingTrigger({ intent: "chat", text: "Look" }), undefined);
});

test("commands that end one after another are counted as one line, the rest are said in turn", () => {
  const join = (...lines: TriggerLine[]) => lines.reduce<readonly TriggerLine[]>(joinTriggerLines, []);
  assert.deepEqual(join({ label: "job", name: "a" }, { label: "jobs", count: 2 }, { label: "job", name: "b", failed: true }), [
    { label: "jobs", count: 4, failed: true },
  ]);
  assert.deepEqual(join({ label: "job", name: "a" }, { label: "pr", number: 1 }, { label: "job", name: "b" }), [
    { label: "job", name: "a" },
    { label: "pr", number: 1 },
    { label: "job", name: "b" },
  ]);
  // A long night of follow-ups does not grow the entry without end.
  assert.equal(join(...Array.from({ length: 50 }, (_, i): TriggerLine => ({ label: "pr", number: i }))).length, 8);
});

const run = (title: string, state: RunResultCard["state"] = "done", kind: RunResultCard["kind"] = "session") => ({ title, state, kind });

test("results that came back are counted on one line, with how many did not end well", () => {
  assert.equal(resultsLine([]), undefined);
  assert.deepEqual(resultsLine([run("Fix login")]), { label: "results", of: "tasks", count: 1, name: "Fix login" });
  const mixed = resultsLine([run("Fix login", "error"), run("Nova", "stopped", "assistant"), run("Docs")])!;
  assert.deepEqual(mixed, { label: "results", of: "results", count: 3, name: "Fix login", errors: 1, stopped: 1 });
  assert.equal(lineFailed(mixed), true);
  assert.equal(lineFailed(resultsLine([run("Docs")])!), false);
});

test("results a turn takes in are said with its other wake-ups, and the turn counts from the first of them", () => {
  const notice = (id: string, at: number, card: ReturnType<typeof run>, absorb = true): ProjectedEntry => ({
    seq: at,
    id,
    timestamp: at * 1000,
    kind: "notice",
    notice: { kind: "notes", count: 1, preview: "", body: "", line: resultsLine([card]), ...(absorb ? { absorb: true } : {}) },
  });
  const command: ProjectedEntry = {
    seq: 2,
    id: "j",
    timestamp: 2000,
    kind: "trigger",
    intent: "job",
    name: "Jobs",
    absorb: true,
    line: { label: "job" },
    body: "",
  };
  const reply: ProjectedEntry = { seq: 9, id: "a", timestamp: 9000, kind: "assistant", parts: [{ type: "text", text: "Both are in." }] };
  const linesOf = (entry?: ProjectedEntry) => (entry?.kind === "notice" && entry.notice.kind === "notes" ? entry.notice.lines : undefined);

  const { entries } = tallyEntries([command, notice("n1", 3, run("Fix login")), notice("n2", 4, run("Docs", "error")), reply]);
  assert.deepEqual(linesOf(entries[2]), [{ label: "job" }, { label: "results", of: "tasks", count: 2, name: "Fix login", errors: 1 }]);
  assert.equal(entries[3]?.kind === "assistant" && entries[3].turnMs, 7000);
  // A page may begin at any of them, so none is sure to be where the turn begins.
  assert.equal(lastTurnStart([notice("n1", 3, run("Fix login")), reply]), undefined);
  assert.equal(lastTurnStart([notice("n1", 3, run("Fix login"), false), reply]), 0);
});

test("a wake-up nobody is shown begins a turn of its own, hours after the one before; right after one that is shown it is of its turn", () => {
  const unseen = (seq: number): ProjectedEntry => ({ seq, id: `w${seq}`, timestamp: seq * 1000, kind: "hidden", begins: true });
  const shown: ProjectedEntry = {
    ...{ seq: 1, id: "t", timestamp: 1000, kind: "trigger", intent: "job", name: "Name", absorb: true },
    ...systemTriggerOf({ details: jobs(job()), text: "raw" }),
  };
  const notice: ProjectedEntry = { seq: 1, id: "r", timestamp: 1000, kind: "notice", notice: { kind: "routine_result", body: "Nothing new." } };
  const user: ProjectedEntry = { seq: 1, id: "u", timestamp: 1000, kind: "user", text: "Look it up." };
  const says = (seq: number): ProjectedEntry => ({ seq, id: `a${seq}`, timestamp: seq * 1000, kind: "assistant", parts: [{ type: "text", text: "Here." }] });
  const told = (...entries: ProjectedEntry[]) =>
    tallyEntries(entries).entries.flatMap((entry) => (entry.kind === "assistant" ? [[entry.turn, entry.turnMs]] : []));
  const page = [user, says(3), unseen(9000), says(9004)];
  assert.deepEqual(told(...page), [
    ["u", 2000],
    ["w9000", 4000],
  ]);
  // A page is counted from there without what came before it.
  assert.equal(lastTurnStart(page), 2);
  assert.deepEqual(told(shown, unseen(2), says(3)), [["t", 2000]]);
  // Known from the moment it is stored, before anything is said.
  assert.deepEqual([tallyEntries([shown, unseen(2)]).tally.turn, tallyEntries([shown, unseen(2)]).tally.upTo], ["t", 2]);
  // Something its person was only shown is no start of it.
  assert.deepEqual(told(notice, unseen(600), says(603)), [["w600", 3000]]);
  // A note that is read in the turn begins nothing.
  assert.deepEqual(told(user, says(3), { seq: 4, id: "n", timestamp: 4000, kind: "hidden" }, says(5)), [
    ["u", 2000],
    ["u", 4000],
  ]);
});

test("the desktop's offline search finds a wake-up by its command, what that printed, and a task's title", () => {
  const indexed = (intent: "job" | "handover", details: InputDetails) =>
    extractSearchIndexFields(
      { seq: 1, id: "t1", kind: "trigger", intent, name: "Name", absorb: true, details, ...systemTriggerOf({ details, text: "raw" }) },
      1,
    );
  const failed = indexed("job", jobs(job({ description: "Build the installer", outcome: "exited with code 1", tail: "ENOSPC: no space left", failed: true })));
  assert.equal(failed.searchRole, "notice");
  assert.match(failed.searchText, /Build the installer.*ENOSPC/);
  assert.match(indexed("handover", { kind: "handover", title: "Compare prices", project: "acme-app" }).searchText, /Compare prices acme-app/);
});
