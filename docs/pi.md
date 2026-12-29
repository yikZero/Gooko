# How Gooko uses Pi

Gooko is a standalone app built on Pi's packages, not a Pi extension: there is nothing to `pi install`. Each
conversation is an agent process of its own (`src/agent/`), made of two of them:

- `@earendil-works/pi-durable` keeps the conversation in a SQLite file and makes the requests to the model.
- `@earendil-works/pi-coding-agent` brings the tools, skills, extensions, MCP and model sign-ins.

The versions are pinned in `package.json`, and Gooko has its own Pi folder (`~/.gooko/pi`), so your own Pi setup is left
alone.

## Try it

This starts a whole Gooko in a throwaway folder, kills an agent in the middle of an answer, and checks that the answer is
finished from what `pi-durable` had stored. The model is a stand-in on your computer, so it needs no account and costs
nothing. You need Node.js 24.14 or later and pnpm.

```bash
git clone https://github.com/yikZero/gooko.git
cd gooko
pnpm install
node --test --test-name-pattern="recovery/killed-while-it-answers" test/scenarios/recovery.test.ts
```

After the log lines, it ends with:

```text
✔ recovery/killed-while-it-answers
ℹ pass 1
ℹ fail 0
```

The other cases are beside it in [`recovery.test.ts`](../test/scenarios/recovery.test.ts): killed during a command, with
messages waiting, or together with the server.

## See it in your own Gooko

Each conversation has a folder in `~/.gooko/sessions`, with the store `pi-durable` writes. To count the entries of each:

```bash
for store in ~/.gooko/sessions/*/*.sqlite; do
  echo "$store: $(sqlite3 -readonly "$store" 'SELECT count(*) FROM entries')"
done
```

## Where to look in the code

| File | What it does |
|---|---|
| [`src/agent/opened-store.ts`](../src/agent/opened-store.ts) | Opens a conversation: `Harness.open` on `openNodeSqliteStorage` |
| [`src/agent/session.ts`](../src/agent/session.ts) | Drives a conversation: messages in, requests, stopping, compaction |
| [`src/agent/toolbox.ts`](../src/agent/toolbox.ts) | Gives `pi-durable` the tools of Pi's extensions |
| [`src/agent/worker.ts`](../src/agent/worker.ts) | The process of one conversation |

[pi-reuse.md](pi-reuse.md) lists what Gooko takes from Pi and what it adds, and [architecture.md](architecture.md) shows
where the agent sits in the whole.

## Permissions and data

As with Pi in a terminal, an agent has full access to the account it runs as. Conversations stay on your computer, and
what a request needs is sent to the model provider you chose. Gooko itself has no telemetry. [SECURITY.md](../SECURITY.md) has the details.
