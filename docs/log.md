# The server's log

`~/.gooko/server/logs/gooko.log` (`GOOKO_HOME` moves it): what the server did and what went wrong, for a person or an
agent that looks for a cause. It is cut to its newest 5 MB when it passes 20 MB. A line (`src/log.ts`):

```text
2026-12-30T03:01:52.000Z WARN pr-follow: could not read a PR conversation=c_1 pr=https://github.com/acme/app/pull/12 error="timed out"
```

- **Time**, in UTC.
- **Level.** `INFO`: what it did. `WARN`: something failed that is tried again or can be done without. `ERROR`: somebody
  lost something by it, or nobody foresaw it.
- **Part**, one word from the list `LogArea` in `src/log.ts`. `console` is what a package printed by itself.
- **Message**, the same words each time, then **values** as `name=value`, in quotes when there is a space in them.
  `conversation` is always the id of the conversation it is about.
- A stack follows in lines that begin with spaces.

## Looking for something

Search, rather than reading the file whole:

```bash
LOG=~/.gooko/server/logs/gooko.log
grep -E ' (WARN|ERROR) ' $LOG | tail -50       # what went wrong last
grep -A 15 'ref=7f3a2c' $LOG                   # the number an app showed with an error, and the stack
grep 'conversation=c_1' $LOG                   # all of one conversation
grep -E ' (pr-follow|push): ' $LOG             # one part
grep ' stall: ' $LOG                           # when the server was slow, and with what
grep '^2026-12-30T03:' $LOG                    # one hour
```

An error in a request or a command that nobody foresaw reaches the app as "… (error 7f3a2c)" and the log as
`ERROR request: failed ref=7f3a2c what=<method>`, with who asked and the stack (`answerError`, `src/client-errors.ts`).
An error with words of its own for the person (`clientError`) is an answer, not a fault, and is not in the log, unless it
was made around one that nobody foresaw (`clientFailure`).

`node src/cli.ts doctor --export <file>` puts the warnings, the errors and the server's starts and ends in a file to
share, with secrets, addresses and paths taken out. The log itself is not redacted.

What an agent's own tool call is refused with goes to that agent alone. Its process does not write here either: what its extensions report comes as `WARN agent:`, and its last words when it
dies are in the error of the turn.

## Writing a line

`log.info`, `log.warn` or `log.error` with the part, the message and the values; `scripts/line-rules.mjs` refuses
`console` in the server. What changes goes into the values, never into the message. An `Error` given as `error` leaves its
stack and its code, not what a failed command printed; for one that is no surprise give its message. Never log what a person wrote, a file's contents or a secret's value.
