---
name: gooko-run
description: Run the Gooko desktop app and look at it - on made-up data with hot reload, driven from outside (agent-browser, Playwright), hidden or side by side with others. Use before checking a change of the interface by eye, taking a screenshot of the app, reproducing a bug in it, or starting `pnpm demo` or `pnpm desktop:dev`.
---

# Run the desktop app and look at it

Take the first of these that shows the change.

## 1. A control, or a state that is hard to come by: the design page

It needs no Electron, server or pairing. With any Vite of the app running (`pnpm --filter @gooko/desktop dev` alone, port
5199), open `/design-system.html` in a browser and click the section in the list on the left (`agent-browser find role
link click --name Receipts`; the address alone does not scroll there). The buttons at the top switch light and dark. A
state that is not there yet and will be looked at again is added in `apps/desktop/src/designSystem/`.

## 2. A page, or how things work together: the demo

The real app and server on made-up data, apart from `~/.gooko`:

```bash
pnpm demo --dev --hidden > /tmp/gooko-demo.log 2>&1 &     # --lang zh-CN for Chinese; without --hidden to show a person
until grep -m1 '^{"cdp"' /tmp/gooko-demo.log; do sleep 1; done
agent-browser connect <cdp>
```

- The line of JSON (`cdp`, `url`, `log`) comes after some ten seconds, once the app is past its welcome page. The ports
  and the folder are its own, so another agent's demo, a person's and yours do not meet. Give agent-browser a session of
  your own too (`AGENT_BROWSER_SESSION`).
- A change in `apps/desktop/src` shows by itself. After one in `apps/desktop/electron` the app starts again
  by itself: connect again. After one in `src/`, stop the demo and start another.
- What the page logs as an error is in the demo's output, the server's log at `log`.
- Stop it with SIGINT to its `node scripts/demo/main.ts` (Ctrl-C in a terminal): it takes its processes and its folder
  with it. After a kill -9, `pnpm demo --clean` removes the folders of all demos, also of one that runs.
- What the story does not have is added to `scripts/demo/story.ts`, for good when others will want it.

Prefer it to a page with a mocked `window.gooko`: the mock has to be written again for every screen, and shows what you
made up instead of what the server sends.

## 3. A person's own conversations: only when they ask

`pnpm desktop:dev --remote-debugging-port=9333` is the app on the server it is paired with, with everything real: a
message sent there is sent, a setting changed is changed. Pairing it is up to its person.

## Driving it

- Point at things by their ref (`agent-browser snapshot -i`, then `click @e12`, `hover @e12`), not by coordinates: the
  conversation scrolls under them. `scrollintoview @e12` first when it is outside the window. A ref is good until the page
  changes.
- `data-conversation-id`, `data-task-id` and `data-inbox-row` mark rows; `[data-chat-scroll] article` is a message.
- For the theme set `localStorage["gooko.theme"]` to `light` or `dark` and reload.
- Save screenshots in a folder of your own (`mktemp -d`): another agent writes `/tmp/1.png` too. Look at one before you
  say what it shows.

`pnpm test:pages` goes through every page like this and fails when one logs an error; `pnpm verify:changed` runs it.
`pnpm test:pages --shots <dir>` also takes a picture of each in light and dark, in both languages.
