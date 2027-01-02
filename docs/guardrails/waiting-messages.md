# Waiting messages

## Scope

Read this before changing what an app does until the server has answered a command (I8:
`apps/desktop/src/commands.ts`, `apps/desktop/src/messageSends.ts`, `AppState+Commands.swift` and `Outbox.swift` on
iOS), or what happens to a message sent while a turn runs: `src/agent/message-queue.ts`,
`src/agent/reading.ts`, `src/agent/giving-way.ts`, `src/conversation-queue.ts`, `src/conversation-handoff.ts`,
`src/conversation-stop.ts`. The turn itself is in `runs-and-attention.md`, what is drawn in `scroll-and-chat-list.md`.

## Vocabulary

- **Steer and follow-up.** A steer is read by the running turn at its next request to the model, a follow-up when the
  model has nothing more to do. What a plain message of a person is, they choose (`PersonSettings.midTurn`).

## Invariants

- **I1 A person's message is never nowhere.** What a Stop keeps from the agent (`withdraw` in
  `src/conversation-stop.ts`) is recorded `interrupted` in the same synchronous stretch that takes it out of the queue
  or the hand-off, and stays in the snapshot's `unsent` until a device says it has it (`conversations.unsent.dismiss`
  with its key). The Stop's `dropped` only spares the device a look there: an answer may be late, lost or read by
  nobody, so nothing may rest on it. A device writes its draft before it dismisses. A message sent while a turn is
  still stopping waits at Gooko (`Runtime.stopping`): the agent takes nothing more from its queue in such a turn. When
  an agent dies, what waited is in its store (`gooko.waiting`, I2): it goes on waiting for a turn that is resumed, and
  comes back as `unsent` when none is. A device dismisses only what its draft had room for. A message taken out to be
  written anew (`giveBack` of `conversations.queue.delete`) is kept the same way. The server's list of what waits changes
  only with the agent's `queue_update` and its answers.
- **I1b A Stop decides on every message sent before it, and has done so when it is answered.** It is in the conversation,
  or it is `unsent` and in the Stop's `dropped`, from which the device that stopped puts it into the composer. Who says
  which depends on who has the message, and on nothing else: not on whether its sender has heard of it, nor on what its
  hand-off comes to later.

  | The message is | Who says where it goes | It goes |
  | --- | --- | --- |
  | at Gooko: behind another one, the agent starting, no room | the Stop, before it awaits anything (`Handoff.stop`) | back |
  | with the agent, without a place yet: an extension looks at it, a turn is ending, a compaction keeps it out | the agent, in its answer to `clear_queue` (`MessageQueue.clear`) | back |
  | waiting in the agent, whether or not it has answered for it | the same answer | back |
  | read by the model, or what a turn begins with, stored or not | the same answer, as it does not name it | it stays |
  | with an agent that does not answer, or dies of the Stop | the end of that agent (`leftByAgent`) | back, unless it is stored |

  - **The agent's answer is whole.** `clear_queue` is the first half of the Stop in the agent: from then on a message on
    its way in is told "stopped" (`Session.clearQueue`), so none comes in between that and `abort`, and the queue is never
    emptied twice. As `Conversation.abort()` of Durable does, it names what came while the Stop was prepared. No
    `queue_update` goes before it: the messages leave the server's list as they are recorded.
  - **Nobody else gives it back.** As the Stop begins, every device whose message is still being handed over hears
    "accepted" (`Handoff.stop`), as it does when a hand-off has to wait. Were it told later that it failed, it would put
    the message into the draft too, and say that it was not sent. Only who keeps a message itself is told that it failed:
    an assistant, or a task with its first message (`Handoff.isOurs`).
  - **The hand-off looks, it does not decide.** What the agent answers to the prompt after that (`#deliver` in
    `src/conversations.ts`) changes nothing about a message that was withdrawn (`isWithdrawn`).
  - A message is in the answer of one Stop (`Runtime.givenBack`), also of one that failed: two devices would put it back
    twice. `unsent` alone, without an answer, is for what no Stop's device can take: an assistant or a routine stopped the
    turn, the answer was lost, or the agent died after it.
- **I1a A run is not over while a message waits for it.** `agent_settled` says, as in Pi, that the agent goes on with
  nothing by itself. The server takes the conversation for idle on that word, and may stop its process for another that
  waits for room. So the agent looks at its queue last, and nothing is awaited between that look and the end
  (`#endOr` in `src/agent/session.ts`): what came meanwhile is answered in the same run, also when an extension ended
  what the model did. Only a Stop leaves messages behind, which it takes out of the queue first.
- **I2 What waits is stored where it will go.** A person's waiting messages are in the conversation's own store
  (`WaitingDoc` in `src/agent/message-queue.ts`), with what the server shows of each (`shown`, opaque to the agent). A
  message leaves that document in the same transaction that adds it to the conversation, so a crash finds it in
  exactly one of the two. Do not give it to Durable's own inbox: that hands messages over by itself after each answer,
  before a compaction, a changed system prompt or a waiting `/compact` had their turn. What an extension queues is not
  stored: its source tells it again. A new server learns what waits from `get_state` (`adoptWaiting`), which is also
  right where the `commands` row still has the text from before a change (`recordAsWaits`).
- **I3 A message shows until it is stored.** The apps see it in the queue until its entry is there (`took` in
  `src/conversation-handoff.ts`): were it to leave when the agent takes it, it would be gone from the screen for a
  moment.
- **I4 An answer gives way to its person alone.** A message of theirs for the turn that goes on (`now`, set in
  `src/conversations.ts`) ends the request to the model (`src/agent/giving-way.ts`), as does one of their queued ones
  they send now. Not a message of an assistant, a card's answer, an extension's, a `/compact` or what is behind one:
  those are read when the answer is over. A tool that runs is never cut off. What stays of the answer was shown and is
  a whole sentence; it is stored as over (`stop`), so nothing retries it. The thought before it stays to be read and
  is not sent back: some providers take one back only with the whole answer it led to. If the message is taken back
  while the answer ends its sentence, the answer goes on; if after that, the model is told to go on (`takenBackNote`).
  Whose words a waiting message is, the server says (`ownWords`); the apps draw it so by that (`endsAnswer`,
  `ChatRow.givesWay`) and never tell it from the other fields. An answer that gave way does not end its
  turn: when the agent dies then, the next one goes on.
- **I5 Steers that wait are read together.** All of them leave the queue at once (`Reading.take`), up to a `/compact`,
  and only then are stored one by one: were one withdrawn in between, a stored one would be left without a reply.
- **I6 A waiting message is known by its id, never by its text.** The agent's `queue_update` and the answers of
  `arrange_queue` and `clear_queue` name ids (`src/agent/message-queue.ts`); a `/skill:name` waits expanded there
  while the item keeps the person's text. A message the model got meanwhile is in neither list of the answer: it is
  not withdrawn, and putting it back would send it twice.
- **I7 A waiting message is written anew in the composer, not in the queue.** An app takes it out of the queue
  (`giveBack`, I1) and puts it under the draft; sent again, it is a new message at the end. So no app has a state of
  "being edited": the model cannot get the old words meanwhile, and a Stop, another chat or another device find a draft.
  The composer shows what came back at once, also while an input method composes (`ComposerEditorHandle.takeOver`,
  `PasteableComposerTextView.revision`): the server has let go of it, and the next key would write over it. One whose
  files the draft has no room for stays in the queue.
- **I8 A command without an answer has not failed.** When a connection goes, the answer is what is lost as often as the
  command, and only the server knows which. So an app says nothing of it and puts nothing back: the message leaves the
  composer's draft as it is sent, is kept on disk (the outbox) and drawn as on its way, and over the next connection the
  server is asked again under the same key, in the order of sending. It takes a key once (`previousCommandAck`). That the
  key is in the conversation is an answer too. A restart of the server is the same wait. Never put the words back first
  to take them out again later: what was typed since is beside them by then.
  - Only a message that is in the conversation, or still waits to be handled, takes words out of a person's hands. The
    draft is one for all their devices, so one that was given back (`interrupted`, `dismissed`: a Stop, a dead agent,
    taken back on another device) clears no draft anywhere: those words may be the only ones left. The server tells the
    two apart (`duplicate` with `givenBack`, in the answer to a repeated key and in `conversations.commands.get`), and
    no app guesses it from a text or from what is `unsent`. In doubt, twice is better than gone.
  - What was given back is with who took it, or `unsent` (I1). So a device that still has it on its way lets go of it:
    put back from there too it would be in the draft twice. In the draft in doubt, it stays, and the app says that it
    was not sent, which is no error. Sent again by its person (`again`, kept with it) it comes back, as sending it took
    the words out of the draft, whoever had put them there.
  - `givenBack` says whether a device took it already (`taken`) or none did (`unsent`). In the second case, and when it
    never arrived, the draft of the device that asks has the only words there are: it stamps the draft now (`renew`), as
    another device may have emptied its own since these were put back, and only then dismisses what the draft holds all
    of (I1).
  - What a person said goes again by itself (`prompt`, `steer`, `follow_up`, `answer`). A Stop (`abort`) does not: by
    then it can end another turn. Requests do not either, and none of them is a message.
  - For five minutes after it was sent: longer than a restart takes, and still what the person is waiting for. An older
    one is only asked about (`conversations.commands.get`, which runs nothing): it arrived, or it is back in the draft.
  - It is back in the draft, before what was typed since, when the server refused it, when there was no connection to
    send it on, or when it is old and the app has been without a connection for a while, not in the moment it wakes.
  - Only the last leaves a doubt, and only until there is a connection: the app says so, and the same words sent again
    go under the same key, and without a connection they are as much in doubt as before. Then it asks once
    (`conversations.commands.get`), also where the conversation is not open; its key in the conversation tells it too.
    It had not arrived: that is said instead, and the words stay. It had: the notice goes, and the words with it, on
    every device, as long as the draft is exactly what was put back (text, files and quote, by the signature a retry
    is known by). Changed, or back together with others, it is the person's and stays. The key says that it arrived;
    the signature only whether someone has touched it since. That it arrived is news about the draft as it is on that
    device: the emptied draft keeps its stamp, so whatever another device wrote meanwhile is newer and stays.
  - A key that was asked about again was told `duplicate`: if its hand-off then fails, the message is `unsent` (I1), as
    no answer will say so (`toldAccepted`).

## Before you change it

- [ ] Adding a step to a message's way to the model, or a wait? Say in the table of I1b who has it then, and add a row to
      `test/stop-destination.test.ts`. A message that comes back in the wrong place after a Stop is such a step that
      nobody answers for: do not look at the order of two events once more.
- [ ] Adding a source of messages? A `prompt` of its person mid-turn does what they chose (`PersonSettings.midTurn`);
      one of anybody else waits for the end.

## Tests

- `pnpm verify`: `test/agent-session.test.ts`, `test/queue.test.ts`, `test/conversation-handoff.test.ts`,
  `test/bash-to-background.test.ts`; I1b: `test/stop-destination.test.ts` (each row of the table); I8: `test/commands.test.ts`, `test/message-sends.test.ts`,
  `test/host-runtime.test.ts`, `test/given-back.test.ts` (two devices and a Stop, on a real server), and
  `LostAnswerTests` of the iOS app
- `pnpm test:tear`: `test/models/message-queue.tear.ts`, `test/models/agent-session.tear.ts`
- `pnpm test:e2e`: `test/e2e/queue.test.ts`
- `pnpm test:scenarios`: `test/scenarios/queue.test.ts`
