# Follow-ups and the built-in routines

Gooko has one mechanism for acting on its own: routines (`src/routines/`). Something an assistant promised to look at
again, the morning brief and the daytime check are all routines, differing only in kind and default settings. There
is no separate store of leads and no separate patrol.

## Follow-ups (`kind: "watch"`)

A follow-up waits on something that has not happened yet: a reply, a review, a release, an email.

- **Who creates one**: the assistant in a conversation. When it promises to look again, it calls
  `save_schedule(kind: "watch")`, writes how to check into `prompt` (the command, link or integration it would use
  then) and the earliest time a result could exist into `run_at`. If it cannot say how to check on this machine, it
  creates nothing and promises nothing. Gooko and every assistant can create one; the nightly memory tidy-up cannot. A
  person can create one too in Settings → Schedules, with the type **Wait for a result**.
- **When it checks**: from `runAt` on. After a check that finds nothing, the next one comes
  `clamp(now − runAt, 1 day, 3 days)` later: days 0, 1, 2, 4, 7, 10 and 13 (`nextWatchCheck`, defined in
  `src/routines/cron.ts` and re-exported from `src/routines/scheduler.ts`).
- **When it ends**:
  - A run calls `notify_user`: on news, or on finding that it cannot be checked from here, it says so with that tool
    and the follow-up ends.
  - `untilAt` passes (by default 14 days after the first check, at most 60 days): it ends and leaves a line in the
    conversation that created it saying nothing came of it.
  - Ending means turning off. The record stays under **Ended** on the Schedules page, where it can be opened again or
    deleted.
- **Attached to a task**: when `save_schedule` carries `task` (a task id; one of the person's tasks that is
  not done), the result, or "nothing came by the last day", becomes that task's to-do, and a task set aside for
  later comes back with it. While the follow-up is on, the server does not finish the task by itself, neither after a
  week nor for a merged PR, and a quiet task says when it looks next. Finishing the task turns the follow-up off. `task: "none"` detaches
  it.
- **Permissions**: the same as any other routine, with no extra read-only restriction. The run's prompt asks it to
  check and change nothing; a secret still needs the person's approval one by one (`src/routines/secrets.ts`).
- **Where the result goes**: always "notify only on a finding", through the usual notification routing
  (`src/push/routing.ts`): the desktop first, the phone if it stays unread, and silently on the phone during quiet
  hours.

## Following a session's pull request

Separate from routines: a coding session can have Gooko follow its open pull request (`src/sessions/pr-follow.ts`, a
`BackgroundSource`). A follow-up acts on GitHub in the person's name (it pushes, answers and resolves threads), so it is
opt-in: per pull request (saying yes to one PR does not follow another opened later in another of the session's
worktrees), or for every PR, which the person chooses once.

- **Turning it on**: the person flips **Handle this PR automatically** in the session's details (`sessions.pr.setFollowed`), or tells the
  agent, which calls `follow_pr`. When the agent has opened a PR, the tool's description has it end that turn by asking,
  with `wrap_up` quick replies such as "Handle this PR automatically" / "Not now" in the person's language; on yes it calls
  `follow_pr`. It asks once per PR, not after later pushes. Gooko does not watch the agent's commands for a PR: one the
  agent forgot to ask about is not followed until the person says so.
  `follow_pr` looks the PR up at once: without an open PR nothing is turned on and the agent says so. The PRs chosen
  are kept by address (`approved`): `follow_pr` adds the PR it names (the agent passes the address `gh pr create`
  printed; without one, the session's open PRs), the switch the PR shown beside it (a client that does not say: the
  session's own PR). Turned on before a PR was opened, the open PRs the next look finds are the ones chosen. Switched
  off beside one of several PRs followed, only that one stops; a PR followed again starts from a first look.
- **Every PR, without asking**: a switch in Settings → Memory & tasks (each person's own, `autoFollowPrs`, off by default), and
  in a project's settings "Default / On / Off" (`prFollow.auto` in `project.json`, which wins). Then, after each turn,
  Gooko looks for open PRs on the session's branches and takes them up by itself (`#takeUp`), and one its badge shows as
  open is taken up when the badge is read: so also the PRs open when it was switched on. A draft is taken up too: its
  failing checks and conflicts are handed over, what people wrote on it once it is ready for review. A task can so end
  its turn after a push and need not wait for CI, which the tools' descriptions tell it (nor need one that is not
  followed: [the checks of a pull request](#the-checks-of-a-pull-request)). Never one another account opened (a colleague's branch checked out to review), nor one the person stopped
  following (`declined`: by the switch or `unfollow_pr`) until they turn it on again; `unfollow_pr` without an address
  is a no to all of the session's (`declinedAll`), as the PR may have been opened a moment ago. What is on a PR a day old at most
  is news, as reviews may have come while the turn that opened it ran. The agent is told not to ask
  (`GOOKO_PR_FOLLOW=auto`, read when its process starts).
- **A PR that stalls**: a followed one nothing moved on for two working days (no push, no word) is handed over once more
  for that head, if something the session could settle stands in its way: a failing check, a conflict, an open review
  thread (`stalledFeedback`). One that only waits for a review or a merge wakes nobody; the morning brief says whom or
  what it waits for, and does so for the person's open PRs that no session follows too.
- **What it watches**: from the moment it is turned on (what is on the PR already is not news), a failing check, a
  merge conflict, reviews and comments of the repository's people, review threads, and the approval it needs. A round
  is handed over when the head's checks finished and nobody wrote for 5 minutes, at the latest 20 minutes after its
  first item (`src/projects/pr-watch.ts`). The session is woken with one message to handle it as the `pr-feedback` skill
  says: at most 8 times a day, 15 minutes apart; rounds of bots' threads alone at most twice per PR. A project adds its rules
  in `project.json` `prFollow`.
- **An approval** is told once, when the PR has the reviews it needs: GitHub's review decision, or, where the repository
  requires none, one person's approval with nobody still asking for changes. The session then says anew where the work
  stands, since what its task waits on is a free line only an agent can judge: usually a to-do to merge. It merges only
  when its person asked for that. An approval lost (a push dismissed it) and given again is told again.
- **Cost**: only followed sessions are looked at: every 3 minutes, and a followed session without a known open PR is
  asked for one every 15 minutes and after each of its turns. For a session nobody chose to follow, nothing is done about
  its PRs; which it has, and where they stand, is still kept (below).
- **Which PRs a task has** (`src/tasks/prs.ts`, table `task_prs`): one list, which the title, the task list, the
  details, finishing the task and deleting its branches all read, and nobody keeps a PR of their own. A PR is one
  task's: the one that chose to follow it, before the one whose worktree its branch was committed in, before one that
  only names it among its pages (which counts only for a PR opened since the task began, by the person's own account).
  An open PR of a finished task goes on with the task that commits on its branch next.
  - Found by `src/sessions/pr-look.ts`: the branches committed on in the session's worktrees, and in those its agent
    made beside them, are read from git's reflog (`src/projects/worked-branches.ts`), and GitHub is asked for all of them in one query (`src/projects/pr-lookup.ts`):
    after each turn, when the details are opened, and before a task is finished or its branches deleted. During a turn,
    every 3 minutes for a session that pushed a branch without a known PR. PRs known to be open are read again every
    15 minutes (one batched query, `refreshOpen`), so a merge on GitHub shows and finishes its task.
  - A look GitHub did not answer in full (offline, no `gh`, not signed in, a repository it may not read) changes nothing
    on the list, finishes nothing, and is tried again 15 minutes later.
  - Until this list, a session had one PR, in the kv entry `pr-summaries`. It is taken over at the first start and left
    as it was, so a server rolled back finds its own again; the table means nothing to it. Every open task is
    looked at once after a start, two seconds apart, for the others. A PR merged before the list was begun
    (`task-prs-since`) is shown but finishes nothing (`past`), so an update closes no old tasks; no task is ever
    opened again by this.
- **After the merge** (`src/tasks/tasks.ts` `prMerged`, `src/tasks/watch.ts`): once no PR of the task is open and at least one was merged (the
  others closed), its task is finished by the server, without a notification, a to-do left on it
  (most often the ask to merge) included. Not one that asks its person for an answer, that they set aside for later, or
  that a follow-up looks after or just wrote its finding on. Nor before GitHub answered a look begun 10 seconds after its last
  turn ended (`PrLook.sure`): that turn may have opened another. Another turn in the session opens the task again. Its folder is put away a day after its last word and
  its end; the local branches of its merged PRs go too, each only when the PR holds its last commit, and none while a PR
  of the task is open or GitHub does not answer. Nothing is followed while a task is finished.
- **When it ends**: `unfollow_pr` (named, that PR alone), the switch, or the PR found merged or closed with no other
  followed PR open or still to be looked at (one chosen a moment ago).
  A round not yet sent is dropped then. A chosen PR that none of the session's folders is on any more is read by its
  address, so its end is seen too.
- **State**: `pr-follow:<session>` in the kv table, with `on: true` or `on: false` written out. A state from before
  following was opt-in (no `on`) is upgraded once at start: followed if it had looked at a PR and was not switched off,
  otherwise not. A followed state from before PRs were chosen one by one (no `approved`) follows the PRs it had looked at.

## Whose a stopped task is

A stopped task nobody works on is on its person's list. A run an assistant handed out is that assistant's first: one row
of `hand_backs` (`src/tasks/hand-backs.ts`), written from the answer that decides the wake (`evaluateSessionSettlement`).

- **While it stands**, the task is neither its person's turn nor notified; its row says it is with the assistant, and
  spins only while that is in a turn about it.
- **It ends** when the session runs again or the task is finished, when the assistant writes on the task whose move it
  is, and when the turn that read the result ends, unless a command of that assistant will start the next one. What the
  session left to do then stands.
- **The assistant never got to it**: its turn broke off, or nobody read the result for 30 minutes (the wait for checks
  does not count, and a turn that reads it is not cut short), or that assistant was deleted. Its person is notified, once.
  The end of a turn decides only of what that turn read: the next one may begin before GitHub answered for it.
- **Never handed back**: a question, a sign-in that expired, and a run whose failures no longer wake its assistant.

## The checks of a pull request

Every open pull request of an open task has its checks read, followed or not (`src/sessions/checks-watch.ts`): every
minute while some run, else every 3 minutes, and when a task is handed back or a turn of its assistant ends, so a merge
finishes its task within that time. One small query covers all of them (`src/projects/pr-checks.ts`).

- **Which checks count** is GitHub's to say: those of the branch's protection, of the rules as they hold for this
  account, and those a check itself is marked as. Without any, all but the project's `prFollow.ignoredChecks`.
- **A result** is all of those passed, or one failed, on one commit; also a conflict, as GitHub starts no checks on one;
  and after an hour without either, that. Each is told once per commit and result (table `pr_checks`).
- **Who is told** is one party. A failure or a conflict of a followed pull request: its session. Else the assistant
  that has the task (above), passed or failed. Else nobody: a check that failed,
  or a conflict, puts the task on its person's list, naming it, without a notification. So does one its session was not
  told of within the hour (it is woken only so often a day); until then the row says it.
- **With the result**: a task that is handed back while its checks run wakes its assistant once they have a result, or
  after 10 minutes without. A failed run and a question do not wait.

## Daily notification limit

`ScheduleInfo.notifyLimit` is how many notifications one routine may send in a day. An assistant sets it with
`save_schedule`'s `notify_limit`; the interface has no control for it yet, and a save without it keeps the old value.

Once the limit is reached, `notify_user` in a run does not send. The note goes into a small file of that person's
instead (`src/routines/held.ts`: one line each, dropped after 48 hours, at most 20). Every routine run can read it
through `$GOOKO_HELD_NOTES`. The built-in morning brief takes the whole file when it starts (moves it into this run's
directory), checks that each note still holds and includes those that do; notes held while it runs wait for the next
brief. There is no queue, and no other code needs to know about it.

## Pause all

Each person can pause all of their own scheduled tasks (the switch in Settings → Schedules, stored as
`routinesPaused` in their personal settings). While paused, a repeating task lets its times pass and does not catch up
with a burst after resuming; one-off tasks and follow-ups stay pending and run after resuming; running a task by hand
is not affected. An assistant is told about the pause by `list_schedules` and when it saves a task.
A task whose model's login has expired stays due instead, and runs once after the owner signs in again
(`src/model-auth/live.ts`).

## Built-in routines

Like "Weekday PR review" and "Weekly profile and project check-up", these are created for the owner, off by default,
and turned on in Settings → Schedules (`BUILTIN_SCHEDULES`, `src/routines/builtins.ts`):

| Routine | When | What it does | Limit |
|---|---|---|---|
| Morning brief | daily at 09:30 | What needs you today: who waits on your reply, what is due soon, which tasks wait on you. Sends nothing when there is nothing | 1 a day |
| Daytime check | daily at 11:10, 15:10 and 19:10 | Whether a connected app has something waiting on you; it goes into **Suggestions** in the inbox. It notifies only for what cannot wait until tomorrow | 2 a day |

Both only read: integrations, `gh` and the task list. They send no messages, post no comments and change nothing; a
step they could take becomes a suggestion (`suggest_task`), not part of a notification. They see only the apps that
are already connected. Work in another assistant's area goes on that assistant's list (`list`), so starting it opens a
session of that assistant; only Gooko and its routines may name another.

The daytime check keeps no record of what it has said. The server allows one suggestion per source and refuses, with
the reason, a suggestion for a source that is already a task, for one the person dismissed (for a quiet period), and
for one whose earlier suggestion went unanswered, until that source moves again (`src/tasks/suggestions.ts`); the check notifies only for the suggestions it newly
made. A suggestion that no longer holds (they replied, the ticket closed) is withdrawn by its next run. A person who turned
suggestions off (Settings → Memory & tasks) gets only the ones they asked for: the rest are refused with that reason
(`hangSuggestion` in `src/tasks/dialog.ts`), and notifications go on.

When a built-in's prompt changes, a copy nobody edited takes the new prompt at the next start (recognized by the hash
of its old prompt, `refreshBuiltinPrompts`); a copy the person edited is left alone.

The database records which built-ins were created (`schedules_builtin_seeded`): one that was deleted is not created
again, and a new one is created at the next start. Members get none yet.
