# The turn that is going on

Read this before changing `src/agent/live-source.ts`, `src/turn-live.ts`, `src/shared/live-turn.ts`, or how an app
reads a `turn` frame.

An app gets the turn of a conversation as one value: `LiveTurn` says what is being done and since when, its clock, the
message being written, and each step without a result. A snapshot has it whole. After that it comes in `turn` frames, as
what changed in it, and they also bring the entries stored by then. There is no other way an app hears of a turn.

## Invariants

- **An app concludes nothing.** It applies the operations and draws the value: nothing from what is not there, from the
  order frames came in, or from a timer of its own. What it would have to guess is a field the server lacks.
- **One place each.** `live-source.ts` alone reads `pi.live` for what is shown, `liveTurn` alone makes the value, and
  `turn-live.ts` alone sends it.
- **Nothing is told ahead of its entries** (`upTo`, `said`), or words that were read would go away for a moment.
  Whatever becomes of an entry, the next sync that works lets through what waited for it; after two in a row that failed
  the turn goes on without them, and the log says so. There is no timer in this, and one sync at a time is asked for.
- **The agent says where a turn begins** (`agent_start.after`, `Run.fromSeq`), never what is stored by then: a sync can
  have brought the turn's own message already, and a turn that seems to have none is not gone on with when its agent dies.
  Before it has, nothing that is stored is of that run: a summary made so that the message fits is a step of the turn before.
- **What wakes the agent begins a turn, shown or not** (`begins` on a hidden entry, written by `Session.#sendCustom`). Without
  it an answer given hours later counted from the turn before. The apps tell turns apart by `turn`, never by what stands
  between them.
- **What is of the run that goes on, the server says** (`LiveTurn.after`): a turn stored after that entry, without its
  answer (`reply.done`), goes on in the one its person wrote next. An answer that gave way to them (`gaveWay`) is none.
- **Ids last.** A part of a message has the same `id` while it is written and once it is stored.
- **Every step of the turn has a state.** While no agent is up, its steps stand as they did.
- **A failed result says how it ended** (`ended`). For results from before agents said so, `src/shared/turn-tally.ts`
  alone works it out.
- **A turn is over for its person with its answer** (`closing` with `answered`), not with its run, which may ask a model
  for seconds more whose turn it is. Both apps take the head, the fold, Stop and the check mark from that one word.
  What is written then is the next turn: it ends that asking (`Boundaries.signal`) and is listed at the tail, whatever
  `midTurn` is. A task finished then waits for the run to end (`TurnTeller.answeredEnds`).
- **Until it is decided what follows** (`between`), a turn is said to be at what it was at last, though that is over.
  Read as thinking, it thought for a moment under a whole answer.
- **How long a state shows says nothing.** On a busy machine two that follow each other arrive together, and one that is
  over by then is not told at all. Tests hold the order: nothing the turn was not doing, and never back (`strayIn`,
  `TurnWatch`).
- **The name of a step being written** comes from arguments that are whole; what is risky in it, from the whole call.
  The letters of one argument reach Durable together (`byArgument` in `src/agent/answers.ts`): each piece it is handed is
  a commit, and no app shows them.

## Tests

- `pnpm test:e2e`: `test/e2e/turn-scenes.test.ts` (every way a turn goes, recorded for both apps in
  `test/fixtures/turn-scenes.json`; `GOOKO_UPDATE_FIXTURES=1` records them anew), `test/e2e/turn-storing.test.ts`
- `pnpm test:scenarios`: every scenario also follows its conversations as an app does (`TurnWatch` in `test/turn-reader.ts`)
