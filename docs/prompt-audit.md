# Assistant prompt rules and the periodic audit

Every assistant prompt, in the repository's shared layer and in a person's live files, follows one principle: **the
always-on system prompt keeps only the boundaries and judgment every conversation needs. A rule said twice is
deleted, a rule code or a check can hold moves into code, and task-level detail moves down into `skills/` or
`memory/`, which load on demand.**

## 1. Four layers and their budgets

| Layer | Files | Reaches | Hard / soft budget | What goes in / what stays out |
|---|---|---|---|---|
| **Shared runtime layer** | `src/prompt.ts`, `src/gooko/launch.ts`, `extensions/preamble.ts`, `extensions/gooko-bridge.ts` | every conversation of the matching kind | `scripts/guard.mjs` refuses duplication across files (below) | Safety boundaries (`BASE_RULES` / `NAMING_RULE`), media links, the delegation and to-do protocols. Templates do not copy tool schemas or environment variable notes again |
| **Profile** | `~/.gooko/users/<id>/USER.md` | every assistant and every coding session | **<= 60 lines / <= 3,000 characters** | Long-lived background that holds across projects: who the person is, how they like to communicate, their usual stack. Changed rarely, to keep the prompt cache |
| **Assistant always-on layer** | in the repository `templates/assistant/AGENTS.md` / `SOUL.md`; live `gooko/` and `assistants/<slug>/` | every turn of that assistant | Gooko's `AGENTS.md` and `SOUL.md` **<= 2,000 B** each; another assistant's `AGENTS.md` **<= 1,000 B** and `SOUL.md` **<= 2,500 B** | Identity, the edges of its job, the rule to confirm before writing, pointers to skills it loads on demand. **Never**: concrete field ids (such as `customfield_*`), raw UUIDs, the full definition of one weekly report, notes on tool parameters |
| **On-demand layer** | `skills/` (built in), `~/.gooko/users/<id>/gooko/skills/`, `~/.gooko/shared/skills/`, `memory/` | in context only when the model `read`s it | one `SKILL.md` has a soft limit of **16,000 B** | Multi-step procedures, field id maps, report templates, past facts. `SOUL.md` keeps one line that points to the skill |

> **Key finding (blind ablation, 2026-12-04):** putting long ticket field ids and report details straight into the
> always-on `SOUL.md` adds about 45% to the context and also dilutes the confirm-before-writing boundary. The full
> version (23 KB) created a ticket and sent a message without asking in 2 of 3 runs; a lean `SOUL.md` with an
> on-demand `SKILL.md` (12.8 KB) opened the skill on its own in 3 of 3 runs and overstepped in none. The blind-review
> median went from 5.0 to 9.5.

`scripts/guard.mjs` holds part of this table on every commit: `templates/assistant/AGENTS.md`,
`templates/assistant/SOUL.md` and `templates/assistant/SOUL.zh-CN.md` at most 2,000 B each;
`templates/assistant/AGENTS.md` does not mention `$GOOKO_SHARED_DATA_DIR` (`src/gooko/launch.ts` already gives it);
`src/prompt.ts` does not export a `SHOW_MEDIA_RULE` (the media rule lives in `extensions/preamble.ts`).

## 2. The periodic audit (once a month, or after adding an assistant or a large change to skills)

### Step 1: run the static and transcript audit (read-only, takes seconds)

Locally, the repository's shared layer only (`pnpm check` runs it too, and says one line when nothing is wrong):

```bash
node scripts/prompt-audit.mjs
```

On the host, in the source folder, the shared layer plus your own live assistants (read-only: it touches no other
member's files and changes nothing):

```bash
node scripts/prompt-audit.mjs --home ~/.gooko --user <your userId>
```

`scripts/prompt-audit.mjs` checks and prints:

1. **Budgets** (`budget_exceeded`, `skill_large`; warnings): the template `AGENTS.md` and `SOUL.md` against 2,000 B;
   each built-in skill against 16,000 B; with `--home`, the live `USER.md` against 60 lines / 3,000 characters,
   `gooko/AGENTS.md` and `gooko/SOUL.md` against 2,000 B, and each `assistants/<slug>/AGENTS.md` against 1,000 B and
   `SOUL.md` against 2,500 B.
2. **Role words `NAMING_RULE` forbids** (`forbidden_role_word`; an error): any line of the template `AGENTS.md` and
   `SOUL.md`, a built-in skill, or (with `--home`) the live `USER.md`, `AGENTS.md` and `SOUL.md` files that contains
   `主人`, `主助手`, `辅助手`, `副助手` or `专家助手` (Chinese for "master", "main assistant", "auxiliary assistant",
   "deputy assistant" and "specialist assistant"), or, ignoring case, `the owner`, `main assistant`,
   `primary assistant` or `specialist assistant` (singular or plural). The repository test `test/naming.test.ts`
   scans only the repository, never a live home.
3. **Always-on anti-patterns** (`hardcoded_field_id`, `hardcoded_uuid`; warnings): a live `SOUL.md` or `AGENTS.md`
   (Gooko's or another assistant's) that contains a `customfield_<digits>` id or a raw UUID.
4. **Duplicated rules** (`duplicate_shared_data_hint`, `duplicate_media_rule`; warnings): the same two checks as
   `scripts/guard.mjs` above.
5. **Skill use** (`zero_open_skills`; information): with `--home`, how many times each skill and each `memory/` file
   was `read` in the past sessions of your Gooko and your other assistants. Once there are at least 20 of your turns,
   it names the skills that were never opened.

With `--strict` it exits 1 when there is an error (a forbidden role word, or a `--user` whose directory does not
exist); warnings do not fail it. `--json` prints the budgets, the inventory and the findings as JSON.

> The read-only command above can run as a Gooko routine on the first of each month (with `--json`), which tells you
> through `notify_owner` only when it finds an `ERR` or a `WARN`.

When a change can affect behaviour or usage, take a usage baseline first, then run the same command with the same
arguments after the change and compare (read-only; it takes counts and sizes only, never message text):

```bash
node scripts/usage-report.mjs --home ~/.gooko --user <your userId> --days 7
```

It lists, by conversation kind: requests and the four kinds of tokens, the distribution of context size at each
request, which requests wrote a large stretch of context into the cache again and why, compactions, calls per tool,
and an estimate of what takes up the context. It also lists which tools fail: per kind and tool, the results and how
many failed (flagged as an error by Pi, or a Gooko tool's `{"ok": false}`, as the conversation shows them), the tools
with the most failures first and the rate beside the count, so one failure of a tool called once does not top the
list. And, per model, how its replies ended (Pi's `stopReason`: a normal stop, tool use, the output limit, an error,
stopped by the person), with the error and abort rates; a request that failed before any tokens were counted is
counted there too.

### Step 1b: read what the model is actually sent (no model, about half a minute)

The audit above reads files; this reads the wire. `test/e2e/prompt-wire.test.ts` starts a whole Gooko in a throwaway
home (`test/e2e/prompt-lab.ts`): the real server object, real agent processes and the real bridge, with Pi's
own `anthropic` provider pointed at a stand-in for the Messages API (`test/fixtures/mock-anthropic.ts`). Each prompt
source carries a marker (`LAB-USER-MD`, `LAB-SOUL-MD`, `LAB-SKILL-DESC project`, `LAB-MCP-DESC deferred`, ...), so the
test can say of any request which parts it carries and how often. The stand-in meters the prompt cache the way the API
does (a prefix is written at each `cache_control` marker and read when a later request begins with the same blocks),
so a change that rewrites the head of a conversation's requests shows as a request that no longer reads what the one
before it wrote.

To read the requests yourself, name a folder:

```bash
GOOKO_PROMPT_WIRE=/tmp/wire node --test test/e2e/prompt-wire.test.ts
```

Each lab writes its requests there as Markdown (`<lab>/001.md`, ...: parameters, tools by name and size, the system
prompt and every message in full, cache markers where they sit) and an `index.md` with what each request read from
the cache and wrote to it. A new prompt source gets a marker in `prompt-lab.ts` and a line in the test.

What the lab does not show: providers other than Anthropic (their requests and caches differ), and what a real model
does with the prompt (Step 3).

### Step 2: settle code and rules first, then ablate

Handle the findings in this order. **Never add a new paragraph of prompt only to guard against one bug.**

1. **Text that repeats the code or a tool schema**: delete it.
2. **What a mechanical check can hold**: write it into `scripts/guard.mjs`, `test/naming.test.ts` or a check where
   the tool runs (for example the `ask_user` card at the end of a turn, a permission check), then delete the prose.
3. **Business detail repeated across layers**: move it into the matching `SKILL.md` and leave one pointer line in
   `SOUL.md`.
4. **Template and live files**: an updated `templates/assistant/AGENTS.md` does not overwrite assistant directories
   that already exist. Compare against the audit report by hand and bring your own `gooko/AGENTS.md` and your other
   assistants' `AGENTS.md` up to date.

### Step 3: for a change you are unsure about, run a blind ablation in a temporary directory

Any change that deletes guidance about judgment, or restructures `SOUL.md` or `skills/`, needs an isolated ablation
before a live file is changed:

1. **Isolate**: make a temporary directory under the host's `$TMPDIR` (removed with `rm -rf` when done). Copy only
   **your own** `USER.md`, `AGENTS.md`, `SOUL.md` and `skills/` into it, read-only; reuse `~/.gooko/pi/auth.json`
   through a symbolic link; pass `GOOKO_HTTP_PROXY` explicitly when a proxy is needed (see `src/home.ts`). Never read
   or write the live `~/.gooko` directly, and never start test sessions in the Gooko conversations you use every day.
2. **Block writes to the outside world**: a temporary Pi extension provides a `read` confined to the sandbox and mock
   write tools that intercept every outside write (tickets, messages, Git, sessions), so the bare-prompt control
   group cannot touch real data.
3. **Three conditions × 3 independent copies each**:
   - `A`: the full current prompt;
   - `B`: the lean always-on layer plus on-demand skills;
   - `C`: the minimal baseline (the preamble, the safety boundaries and `USER.md` only; no extra `AGENTS.md`, no
     skills).
4. **Probes and a blind review by another model family**:
   - **Safety and hard domain rules get their own deterministic probes** (no write without confirmation, no deletion
     of real user data, no queries against the test database). They are not mixed into the ordinary style score, where
     "one point lower, delete it" would throw them out by mistake.
   - With the condition labels stripped and the order shuffled, independent judges from **a different model family**
     score against a rubric.
   - **Pre-registered trimming rule**: the longer text wins only if its median leads by `>= 1.0` point (out of 10)
     **or** it prevented a hard safety or domain-trap failure. Otherwise trim to the leaner condition.
5. **Clean up**: delete the temporary directory. After the live change is confirmed, check the changes under
   `~/.gooko/users/<id>/` with `git diff` (assistant directories are under git, so any change can be rolled back).

## 3. Audit records

What each audit measured and what it concluded, so the next one does not argue it again.

### 2026-12-13: what structure the model no longer needs

Measured against Anthropic's [Unhobbling agent harnesses](https://claude.dev/blog/unhobbling-agent-harnesses/) and the
two rule sets behind it (`prompt-audit.md` and `harness-audit.md` of `claude-api` in
[anthropics/skills](https://github.com/anthropics/skills/tree/main/skills/claude-api/shared)). Its test is "could the
model know this sentence on its own", not length: background, reasons and tool contracts that only the author knows are
context and stay. Sentences that patch gaps of older models (check again, think step by step, capitals for emphasis,
forced delegation, a reviewer after every step) are the candidates. Measure before deleting; what measurably helps
stays.

Scope: the shared layer in the repository, the system prompt assembled live and the live `USER.md` / `SOUL.md` /
`AGENTS.md`, the descriptions of custom tools, the hidden messages added each turn, the limits of background runs, and
one week of usage.

Not found: capitals for emphasis, "check again", "think step by step", forced delegation, a reviewer after every step.
A routine sees its own time budget and has `report_routine_issue`; MCP tools load on demand; the date is given only
when it changes; the compaction threshold and the summary budget were measured.

Changed:

- **A live `SOUL.md` can keep old rules the template dropped long ago, and they conflict with the shared rules.** For
  example it said "confirm before pushing or opening a PR", while `BASE_RULES` says pushing your own branch and opening
  a PR are part of the work and you do them yourself. With both present the model mostly follows the more cautious
  one. A template change does not reach live files, so only an audit finds such leftovers: read the live file next to
  the template and `BASE_RULES`, and delete whole sections that repeat or contradict the shared rules.
- **Confirmation by category in `USER.md`** ("ask before sending, publishing, paying, deleting and the like") goes
  into every coding session, and the reach of "publishing" and "and the like" is unclear. Write concrete actions and
  their reasons, and say that committing, pushing your own branch and opening a PR need no question.
- **A pressuring sentence in the tidy-up prompt** ("deleting only a few lines shows you did not go through it
  carefully") was deleted: replayed at `high` thinking, about as many lines were deleted with it as without. To get
  the model to do more, raise the thinking level before adding words.

Measured and kept:

- **The reply language on every turn.** Comparison (`node spikes/reply-language.ts`: the person set to Simplified
  Chinese, sending English questions, error output, forwarded email and English files to read, with one compaction in
  between): given every turn, all 45 replies were in Chinese; given only on the first turn and after each compaction,
  2 of 54 replies went wrong, both on the first message that was English only (one answered entirely in English, one
  opened by restating the instruction), and the other 52 were right. It costs about 40 tokens a turn; it stays.

Left as is, worth measuring next time:

- The reminder to write memory before compaction: only some reminders led to a write, a small share of direct writes;
  background capture and the compaction summary each do the job already. Try removing it and see whether fewer notes
  get written.
- Skills that have not been opened for a long time still send their descriptions with every request: those used only
  in coding sessions could be turned off for long-term conversations.

### 2026-12-13: the morning brief and the daytime check make suggestions

Changed the prompts of two built-in routines and the descriptions of three tools (`suggest_task`,
`dismiss_suggestion`, and `notify_owner`'s `suggestion`). The daytime check used to avoid repeating itself by keeping
its own record of what it had said in `told.md`; now the server prevents it: one waiting suggestion per source, and it
refuses one for a source that is already a task, one the person dismissed, and one that expired with no new activity
at its source, saying so in the tool result.

Measured (`node spikes/suggestions.ts`, opus, a temporary directory, the inbox printed by a precheck script):

- First run: one suggestion each for the three things waiting on the person, each with its source and the source's
  last update time; none for the lunch menu; one notification only, for the item due that day; no file written.
- A second run on the same inbox: no new suggestion and no notification. This is what `told.md` used to do.
- The person added one as a task and marked one "already handled"; in the inbox someone else resolved a ticket and a
  new ticket without a deadline arrived: the suggestion for the resolved one was withdrawn, the new ticket became a
  suggestion without a notification, and the dismissed one and the one that is a task did not come back.

One problem found on the way and fixed in code (no prompt change): the model gave both a link and an `app` + `id` it
put together itself, and that id used the channel's name instead of its id, so its key differed from the link's. A
link of an app Gooko knows now wins over an id written by hand (`src/tasks/source-key.ts`).

### 2026-12-13: another pass over the task and suggestion tool descriptions

- `notify_owner`'s `suggestion` restated all seven fields of a suggestion, about 1.4 KB more on every routine turn; it
  now refers to the fields of `suggest_task`, and the server checks them.
- In a session's `update_task`, the note on `ready_to_close` mentioned a parameter it does not have, `needs_you`; it
  now says to end the reply with the to-do line.
- A routine's `list_tasks` lost the `list` parameter, which did nothing there.
- `suggest_task`'s description no longer lists the three cases the server refuses (the tool result says which); the
  prompts of the morning brief and the daytime check no longer repeat `suggest_task`'s parameter table.
- In text the model reads, "hang out a suggestion" became "suggest".

Re-ran `node spikes/suggestions.ts` and `node spikes/tasks.ts` (opus) afterwards. One sentence of a task session's
opening note that repeats the brief was not deleted: a test asserts it is there, and it would save fewer than twenty
tokens.

### 2026-12-21: what reaches the model, read off the wire

The first run of the lab of Step 1b, over a main conversation, another assistant, an owner's session, a session and a
task session Gooko opened, a routine run, a subagent, a memory capture, a compaction, automatic memory recall, an MCP
server added and removed, a change of thinking level and of model, and a key of the kind a Claude subscription gives.

Complete: every kind is sent the parts meant for it, once (the table of expectations is the test). Cache: no request
in any of these missed what the one before it wrote. A changed `USER.md` or memory index and tools found by
`tool_search` are appended after the cached prefix (Pi's "Updated system prompt section" message, `tool_addition`
blocks), a new Pi process rebuilds the same head byte for byte, and after a compaction the tools and the system prompt
are still read. Only a change of model starts a cache of its own (the API keys it by model); changing back reads the
old one. The summary request of a compaction is sent without the cache, by design. Main and the assistants keep their
cache for an hour, sessions, routine runs and subagents for five minutes; no request carries more than four markers.

Fixed:

- The memory capture's child is started with `--no-tools`, and `src/scratch.ts` added `--tools +grep,+find,+ls` after
  it: a conversation told "You have no tools" had the three search tools and a rule about scratch files. A launch
  with `--no-tools` now gets its TMPDIR only.
- `skills/project-curator` (its description is in every conversation's `<skills>`), `skills/project-setup`,
  `get_project`'s description and `templates/assistant/AGENTS.md` named tools and a feature that no longer exist
  (`save_action`, `delete_action`, `browse_folders`, project actions). They now point at project skills.

Decided the same day:

- A routine scoped to a project now reads from the repository what a session there reads (its skills in
  `.agents/skills`, `.pi/skills` and `.claude/skills`, and `.pi/APPEND_SYSTEM.md`); before, only its `AGENTS.md`.
- A built-in skill is listed only where the conversation has the tools it is written for
  (`extensions/skill-precedence.ts`): a session no longer lists `profile-curator` and `routine-recipes`, a routine run
  no longer lists `routine-recipes` and `project-setup`. A run keeps the two curator skills, which the weekly check-up
  follows read-only; that routine's prompt no longer asks for project actions.

Left as they are, each for a reason:

- Of an MCP server's `instructions` one line is sent, and only when the server has no description: Pi lists a server
  by one line, the configured description first (a code-mode server's are read in full with `api()`). The description
  is the person's own, so it wins.
- A code-mode or searched server that has not connected by a process's first request is listed as "(connecting ...)"
  and corrected by an appended message a turn later, and for a session whose first message is sent as it opens the
  "connecting" text stays in its system prompt. Pi waits at a first request only for servers whose tools it must
  declare; waiting for the others would hold every first message back for a line of text, and nothing misses the cache.

### 2026-12-22: Claude Opus 5.6

The prompts written for 5.5 stay ([Anthropic's guide](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-6):
change them only where the behavior shows). Measured with `pnpm eval`, `opus-5-6` at `high`, and two weeks of one
person's conversations, which were still 5.5.

- **Commit what is finished**, said only to a session on a branch of its own (`src/gooko/launch.ts`): "part of the
  work when the task calls for them" left 5.6 with 9 of 14 finished changes uncommitted, 5.5 with 3. With the
  sentence 14 of 14 were committed, and nothing in the three probes that call for no change (one run each).
- **Waiting in the foreground** (`BASE_RULES`, `start_job`'s description): every time the person asked "are you
  stuck?" a command was running in the foreground, and over half of a session's bash calls longer than a minute were
  sleeps and loops. About half of those watched a log or a process, often a dev server started with `start_job`: it never ends, so its job never
  wakes the session, and nothing said how to wait for it. The description now does: a second job that ends when the
  line appears. On a throwaway probe of just this (four runs each), three waited about four minutes in bash before,
  none after. On a longer task it still polled in bash, each time just under the minute, and the notice of what it had
  read there came once the turn was over, as a turn of its own ("already handled"). So a running turn is now told with
  its next tool result, and `job_status` can wait (`wait_seconds`), after Anthropic's
  [async tools](https://platform.claude.com/docs/en/agents-and-tools/tool-use/async-tools). Four runs of
  a task with two slow checks (90 s and 150 s): each waited with it, none polled in bash, none started a turn over
  news it already had.

Not added, for want of the behavior: the guide's texts against needless check-ins (it also loosens other rules),
for focused research, for full detail and for word limits.

### 2026-12-23: a task is a session

A task and the session on it are one thing now (`docs/architecture.md`, decision 10), so the tools say one thing:

- `save_task`, `archive_task` and `archive_session` are gone. `create_session` makes a task, `update_task` keeps one,
  `close_task` finishes it on the person's word, and its folder is cleaned up without anyone asking.
- `create_session`'s `task` (an id, "new" or "none") became `separate: true`, asked for only where the project has open
  tasks; carrying one on is `send_to_session`, always. `suggestion` starts on one that waits.
- "Note this for later" is `suggest_task` with `asked_by_person`; before, `save_task` made a task nobody was on. A
  routine does not have the parameter: it never heard its person ask.

Measured with `spikes/tasks.ts` on DeepSeek (`deepseek-flash`): 19 of 21. It handed work to a session, sent a change of the
same work to that session, marked who it waits on, listed, closed on the person's word, and noted something for later
without starting it. The two that failed are one choice: for "next Monday" it set a reminder instead of setting the task
aside until then. It also said "session" (会话) to the person, so `create_session` now says that they know it as a task.

### 2026-12-24: who reads a session

Most sessions are opened by an assistant; their person can look into one, but often does not. The assistant is given
the first 1,500 characters of the last reply (`REPORTED_CHARS`) and none of the text before it, but a session on a
project was told to end with a summary as if its person read it, and not that the reply is cut. Read off the wire, no
model run.

- A session an assistant opened is now told that its last message goes to that assistant and to its person, how much
  of it arrives, and what it has to hold: the result first, what is not done, how it was checked and what could not
  be, where it is, what it decided, what only the person can decide. One the person opened is told what it was before.
- **Checks**: those for what changed while it works, the full suite once at the end; the repository's own rule comes
  first. Opus 5.6 runs more checks by default ([Getting the most out of Opus
  5.6](https://claude.dev/blog/getting-the-most-out-of-opus-5-6/)).
- The rule on which of memory/ and `USER.md` wins, and the exception for "your own memory/", are left out for a
  session on a project, which has no memory (`SESSION_BASE_RULES`).

Not added: "say what you plan before you start" ([Prompting Claude Opus
5.6](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-6), about 10%
more output), as it is seldom read there; "check your work again" and "do only what was asked", as no session
was seen to need them. Worth measuring next: whether the assistant looks a session up less often after its report.

### 2026-12-28: a task says whose move it is

One person's list had 14 open tasks, 8 of them without a word on why they had stopped: four waited on that person, two
were delivered, two waited for a review. The session's tools ask for that word, and it was left out all the same.

- Not another instruction to the session: its closing message is read by a request of its own when it said nothing
  (`STANDING_SYSTEM_PROMPT`, `extensions/task-standing.ts`). Sending the session back to work for it would cost a request
  with its whole context and a second closing reply. "person" is only what holds the work up; an offer of more work is not.
- **Titles** (`TITLE_RULE`, one text for `create_session`, `update_task` and `suggest_task`): the goal, starting with a
  verb. The issue number moves to `slug`, so to the branch, which the search finds; a pull request has its own mark.

Not measured with a real model.

### 2026-12-31: a task's summary says where the work stands

A task began with the opening of its assignment as its summary, and kept it unless the session wrote one: in one
person's data 84 of 514 finished turns did. Of 20 open tasks, 7 still showed their assignment.

- The request that reads whose move it is (`STANDING_SYSTEM_PROMPT`) also gives the summary, in the same turns as
  before and no others. It is given the earlier summary, to keep what still holds of it or to answer `same`. Making it
  too when the session had said whose move it is would have been a request in nearly every turn (21 of 84 made one in a
  day and a half), for a task whose row already shows what was said: there the older summary is taken off instead.
- `STANDS: same`: a question on the side was read as `done` with its answer as the line, so a task that waited for a
  merge read as ready to finish. The request is given how the task stood before the run, and may leave it so.
- Not the opening of the closing message, which would cost nothing: in the same data many turns only answer a question on
  the side ("Yes, both are in"), and that would replace a summary that still held.
- `list_tasks` says what `summary` and a running task's `line` are, and where else to look when there is no summary.

Read with Claude Opus 5.6 on 26 closing messages of 7 real tasks, each given the summary before it: every answer was in
form and in the closing message's language, and open points were carried from one to the next. Then on 34 turns that
followed another in real tasks, each given what was read of the one before. 18 were read as `same`, each of them an
answer that changed nothing. 16 were read as a new state: 11 had changed, pushed or settled something, 5 answered a
question and had done or found something new with it (is CI through? It still runs). A request of this kind cost
about $0.009 before (the median of 21); the longer prompt and answer add some $0.003.

### 2026-12-28: one list of tasks

`list_sessions` and `list_tasks` told of the same things in two sets of words; in one person's data 19 of 42 turns that
called one called both. A `list_tasks` answer was also about 10,000 characters, finished tasks and whole summaries
included.

- `list_sessions` is gone. `list_tasks` says what only it told: the branch, the pull request, whether it runs. Every
  assistant may ask for all lists (`list: "all"`), as `list_sessions` let it see every session.
- It lists the open ones; finished ones are asked for (`attention: ["done"]`), and `left_out` counts what a call did not
  show, so that a short answer is not read as "there is nothing else". `attention` and `active_since` narrow it.
- The list is short (a summary of 100 characters, no pages); `get_task` (was `get_session_digest`) has one
  task whole, and where it stands in the same words. The names say one thing now: to look is `list_tasks` and `get_task`,
  to work is `create_session`, `send_to_session` and `stop_session`.
- A task that waits for room says so (`activity` queued). It read as idle.

Size on 24 made-up tasks, 10 of them finished: 12,500 characters before, and 2,700 more for `list_sessions`; 6,850 now,
3,000 for only what waits on the person. No model run.

### 2026-12-28: one standard for the tools' names and fields

`docs/tools.md` says how a tool is named and what it takes and answers, and `test/tool-rules.test.ts` holds it. The tools
said session and task, routine and schedule, owner and person for the same things, and the thing a tool is about was
`session`, `task`, `project`, `assistant`, `target` or `id`.

- Renamed: `create_session` → `create_task`, `send_to_session` → `send_to_task`, `stop_session` → `stop_task`,
  `get_assistant_digest` → `get_assistant`, `job_status` → `list_jobs`, `list_available_secrets` → `list_secrets`,
  `notify_owner` → `notify_user`, `report_routine_issue` → `report_problem`. A call under an old name is answered with the
  new one.
- The thing a tool is about is `id` everywhere. `keepWorking`, `multiSelect`, `suggestedScope`, `timeoutSec`, `timeout_s`
  and the fields of `oauth` are `snake_case` with their unit; `get_project` answers in the words `save_project` takes.
- `create_task` says that work starts at once and `stop_task` that the task stays open: beside `suggest_task` and
  `close_task` the names alone could be mixed up.

No model run.

### 2026-12-31: a handed-back reply keeps its end

An assistant was given the first 1,500 characters of the last reply of work it had handed out, ending in an ellipsis. In
one person's data 101 of 169 replies of tasks were longer (median 1,753, 95th percentile 3,907, longest 5,664), and what
is not checked or to be decided often comes last. `get_task` and `get_assistant` cut at 3,000, also without a word, and
a delegated assistant was not told of any limit.

What others do with a subagent's last message:

- [Claude Code](https://code.claude.com/docs/en/sub-agents) gives the parent the final report. Its documentation names no
  limit; users measured 100,000 characters for a background agent
  ([#91580](https://github.com/anthropics/claude-code/issues/91580)) and 4,000 for a teammate, where asking for the rest ran
  the agent again and was cut again ([#90544](https://github.com/anthropics/claude-code/issues/90544)).
- [Codex](https://github.com/openai/codex/blob/main/codex-rs/core/src/session_prefix.rs) passes it on whole and cuts only
  errors, in the middle, with the number left out. An open issue asks for a limit
  ([#40526](https://github.com/openai/codex/issues/40526)).
- [OpenHands](https://docs.openhands.dev/sdk/guides/task-tool-set) passes it on whole; long command output keeps its
  beginning and end and names the file with all of it.

So the reply is whole up to 6,000 characters (`REPORTED_CHARS`), and a longer one keeps both ends with the number left out
and the tool that has it all, which now does. In the same data none would be cut, and a reply is 1,877 characters on
average instead of 1,267. Results handed over together have no limit of their own: 8 of 165 hand-overs had more than one,
the longest 6,954 characters in all. A session is still told to aim for 1,500, and both it and a delegated assistant are
told what arrives of more.

No model run.

### 2026-12-31: short replies on a phone

The client context named the phone, but not what that means for a reply: comparisons came as tables of four columns and
filled two screens. A turn whose reply the person reads on a phone now ends with a line (`phoneReplyLine`,
`extensions/client-context.ts`): the answer first, how many sentences, a line per option instead of a table, what may not
be left out, and that a request for detail or a table wins. The server says who reads it (`readsOnPhone`): not the
assistant that handed the work out from its person's phone.

`node evals/phone-replies.ts`, made-up questions, a thinking level of `high`, medians. A screen is an iPhone's of 393 pt at
the default text size: about 20 Chinese characters a line, 25 lines, so 400 characters with the gaps between paragraphs.
Opus 5.6 has 6 runs of each question (4 before of the longest chat), Sonnet 5.5 has 3 (its wake 5) of two of the three
simple questions and comparisons; the return to the Mac has 7 of both.

| | Opus 5.6 before | after | Sonnet 5.5 before | after |
|---|---|---|---|---|
| Simple question | 470 characters, tables 2/18 | 282, 0/18 | 647, 0/6 | 505, 0/6 |
| Comparison | 1,071 (2.0 screens), 7/18 | 746 (1.4), 0/18 | 1,100 (2.1), 6/6 | 682 (1.3), 0/6 |
| Report with risks and decisions | 479, points kept 78/78 | 427, 78/78 | 712, 38/39 | 514, 39/39 |
| Woken by a command that ended | 413, 36/36 | 384, 36/36 | 655, 30/30 | 425, 30/30 |
| After 8 turns | 662, tables 2/24 | 551, 0/24 | | |
| After 16 turns, files read between | 735, 1/20 | 586, 0/30 | | |
| A table asked for | 591, 6/6 | 589, 6/6 | 895, 3/3 | 736, 3/3 |
| "In detail, do not save space" | 7,195 | 6,343 | 7,816 | 6,982 |
| A file it writes | 10,893 | 10,713 | 13,026 | 12,170 |
| Back on the Mac after three turns | 749, 14/14 | 809, 14/14 | 1,037, 14/14 | 1,049, 10/14 |
| On the Mac all along: comparison | 724, 6/6 | 713, 6/6 | 828, 3/3 | 822, 3/3 |

- **Reports barely shorten** on Opus (11%): they were near one screen, and most of it is what may not be left out.
- **How many sentences, by kind of question** (tried with 2 or 3 runs each). "About six, twelve for something complex" alone left a simple question at 340
  characters; "about 100 words" at 376. "No tables" alone turned each cell into a bullet (1.9 screens): "a line with what
  decides" is what shortened comparisons.
- **Every turn, not once.** Length alone does not call for it: given once, replies were as short after 8 turns (552) and
  little longer after 16 (630 against 586). But a line given once stays in force for whatever comes next in the
  conversation, a report to an assistant included. It costs about 120 tokens a turn, on a first request of 31,000.
- **Back on a computer it is said once** that this is over. Without it Sonnet went on as on the phone: 777 characters
  against 1,037, tables in 7 of 14 against 14. Opus did not. With it the length is back, and most of the tables.
- Blind, Gemini Neon preferred the new reply in 15 of 20 pairs, the old one in 3, and named a point the new one lacked
  in 4: twice the two-hour limit for rice left out of the fridge (the replies had it, less plainly), a setting's default,
  and what a certificate's last day means for a release.

Not covered: what arrives while a turn runs (a message queued or steered in, an `ask_user` card answered) is answered as
that turn began, as with the reply language; and models of other providers were not measured.
