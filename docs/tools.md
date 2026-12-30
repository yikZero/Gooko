# The agents' tools

How the tools Gooko gives its agents are named, what they take and what they answer. Read this before adding or changing
one. `test/tool-rules.test.ts` holds what a check can hold, for every tool the bridge registers; the rest is for review.
The apps' requests have the same rules in `camelCase` (`docs/api.md`). Not ours to name: Pi's own tools (`bash`, `read`,
`edit` …), the computer driver's, and those of a person's MCP servers.

## Before adding one

Every tool is in every request, and two that look alike are mixed up. See first whether one there can take it: a filter or
an `id` on a list, a field on a `save_`. Calls that always come one after the other are one tool.

## Names

- `verb_thing`, `snake_case`: `list_tasks`, `send_to_assistant`. The same action in another place starts with the place:
  `browser_`, `computer_`, `machine_`.
- One word for each thing, in names and in fields:

| Say | Never | What it is |
|---|---|---|
| `task` | session | A piece of work on an assistant's list, with the session that does it. The person sees one thing, and so does the model |
| `schedule` | routine | A scheduled task. A description may say routine |
| `user` | owner | The person the conversation belongs to. `owner` is the server's admin (`docs/multi-user.md`) |

  The others are plain: `assistant`, `project`, `job`, `secret`, `skill`, `member`.

- One verb for each action:

| Verb | What it does |
|---|---|
| `list_` | Many, short. With its own `id` it gives that one whole, where no `get_` does |
| `get_` | One, whole |
| `save_` | Creates; with `id`, changes that one and leaves the fields not given. A wrong `id` is an error, never a new thing |
| `create_`, `update_` | Where a caller can do only one of the two, or making one starts work (`create_task`) |
| `delete_` | Gone for good |
| `start_`, `stop_`, `run_` | Something that runs. `run_` answers with how it went |
| `set_`, `add_` | One property of a thing; one more of something it has |
| `send_to_` | Words to someone else |
| `request_` | Asks the person for it on a card |

  Another verb is for what none of these says (`close_task`, `note_project`); the check has the list.

## Fields

- `snake_case`, each with a description: what it is, its default and its limits, and where an id comes from.
- The thing the tool is about is `id`: `get_task` takes `id`, not `task`. What a person names goes by `name` (a skill, a
  secret, an MCP server), a pull request by `url`. Any other thing is its word: `project`, `assistant`, `task`.
- A length has its unit (`timeout_seconds`). A moment is ISO-8601 with its offset.
- A fixed set of values is an enum, not a string that a sentence explains.
- A tool that does what Pi's does elsewhere keeps Pi's fields (`machine_edit`: `oldText`).

## Answers

- `snake_case`, and the same names as in the tool that writes them: what `get_project` gives, `save_project` takes.
- Only what is set, and what helps with the next step. Never what the call itself said, and no text that was just written.
- Short by default. What is left out is counted, with how to get it.
- A part of a call that was not done is said in `note`.
- An error says what was wrong and what to do instead: the right ids when there are few, else the tool that lists them
  (`idHint`, `src/client-errors.ts`).

## Words for people

A person never reads a tool's name. Each tool has a row in `src/shared/tool-steps.json`: a verb, and which field says what
it acted on. The verb has words for running and done in both apps and both languages (`chat.step.*` on the desktop,
`tool.verb.*` on iOS). Pi's `label` is not written: `extensions/define-tool.ts` fills it, and nobody sees it.

## Renaming one

- A migration writes the stored calls under the new name, and a renamed field under its new key, so that conversations from
  before keep their words (`entries`: the model's calls, their results and the calls of scripts; `history_generation`, so
  that the apps ask for them anew; `src/migrations/021-one-shape.ts` did it for all there were). No table of old names and
  no second key stays behind. The old name is never used for something else.
- The prompts, skills and docs change with it. When a built-in schedule's prompt does, its old hash goes into `supersedes`
  (`src/routines/builtins.ts`).

## Exceptions

They are in the check, each with its reason. The list only gets shorter: an exception no tool needs any more fails too.

## Where this comes from

[Anthropic, Writing tools for agents](https://www.anthropic.com/engineering/writing-tools-for-agents) (few tools,
prefixes, plain field names, short answers, errors that help) and
[Define tools](https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools);
[OpenAI, Function calling](https://developers.openai.com/api/docs/guides/function-calling) (enums, fewer than 20 tools at
the start of a turn); [MCP SEP-986](https://modelcontextprotocol.io/seps/986-specify-format-for-tool-names) (the form of a
name, old names kept as aliases); GitLab's
[MCP rules](https://docs.gitlab.com/development/duo_agent_platform/mcp/) (`verb_object`, `save_` for both, held by CI).
