---
name: gooko-run
description: Run the Gooko desktop app, or the iOS app in a simulator of your own, and look at it - on made-up data with hot reload and scenes for states that are hard to get to, driven from outside (agent-browser, Playwright), hidden or side by side with others. Use before checking a change of the interface by eye, taking a screenshot of the app, reproducing a bug in it, or starting `pnpm demo` or `pnpm desktop:dev`.
---

# Run the app and look at it

Take the first of these that shows the change.

## 1. A control, or a state that is hard to come by: the design page

It needs no Electron, server or pairing. With any Vite of the app running (`pnpm --filter @gooko/desktop dev` alone, port
5199), open `/design-system.html` in a browser and click the section in the list on the left (`agent-browser find role
link click --name Receipts`; the address alone does not scroll there). The buttons at the top switch light and dark. A
state that is not there yet and will be looked at again is added in `apps/desktop/src/designSystem/`.

## 2. A page, or how things work together: the demo

The real app and server on made-up data, apart from `~/.gooko`:

```bash
pnpm demo --dev --hidden > ${TMPDIR:-/tmp}/gooko-demo.log 2>&1 &     # --lang zh-CN for Chinese; without --hidden to show a person
until grep -m1 '^{"cdp"' ${TMPDIR:-/tmp}/gooko-demo.log; do sleep 1; done
agent-browser connect <cdp>
```

- The line of JSON (`cdp`, `url`, `log`, `name`, `pair`) comes after some ten seconds, once the app is past its welcome
  page. The ports and the folder are its own, so another agent's demo, a person's and yours do not meet, and
  `pnpm test:pages` and `pnpm verify:changed` pass while it runs. Give agent-browser a session of your own too
  (`AGENT_BROWSER_SESSION`).
- A change in `apps/desktop/src` shows by itself. After one in `apps/desktop/electron` the app starts again
  by itself: connect again. After one in `src/`, stop the demo and start another.
- What the page logs as an error is in the demo's output, the server's log at `log`.
- Stop it with SIGINT to its `node scripts/demo/main.ts` (Ctrl-C in a terminal): it takes its processes and its folder
  with it. After a kill -9, `pnpm demo --clean` removes the folders of all demos that do not run.

### A state that is hard to get to: scenes

`pnpm demo --dev --hidden --scene prs,ask` adds scenes to the story; `--scene list` says which there are (tasks that
report back, a long turn, one that is tidied up, retried and asks, several pull requests, a card, a command in the
background). Do not change `scripts/demo` for a picture:

- Their tasks are in the project "Scenes", with the ids `scene-<name>`: `[data-conversation-id="scene-prs"]` in the page,
  `gooko://conversation/scene-prs` on iOS.
- One of your own is a file anywhere, `--scene $TMPDIR/mine.ts`: ten lines, the example is at the top of
  `scripts/demo/scenes.ts`. One that others will want goes in there.
- A scene stops where there is something to see. `pnpm demo next` lets the model go on, in all of them.
- `pnpm demo offline` cuts the network: the apps lose the server, which goes on with its work (`next` too), and catch up
  after `pnpm demo online`. `pnpm demo down` kills the server in the middle of what it does; `online` starts it again.
  `pnpm demo pause` leaves the apps connected to a server that answers nothing until `pnpm demo resume`.
- The demo's `gh` merges: press the button in the app, and the task finishes by the server's own rules.

With several demos of one checkout, add `--name <name>` (the JSON's) to `next`, `offline`, `down`, `online`, `pause`,
`resume` and `pair`.

### On iOS

```bash
pnpm demo --dev --hidden --lang zh-CN --udid <a simulator that is on> > ${TMPDIR:-/tmp}/gooko-demo.log 2>&1 &
until grep -m1 'The iOS app is open' ${TMPDIR:-/tmp}/gooko-demo.log; do sleep 2; done     # after the build: minutes the first time
```

- It builds the app of this checkout, installs it without the pairing it had, in the demo's language, and opens the
  pairing link. Press "Open" where iOS asks, then "Connect" ("连接"). Nothing else in the simulator is changed.
- Take a simulator of your own: with `--udid` nothing says whose it is, unless another demo has it. `--ios` is one
  simulator for everybody, "Gooko Demo", which it erases first, and does not go with `--dev`.
- A pairing link works for ten minutes. Another: `xcrun simctl openurl <udid> "$(pnpm -s demo pair)"`. The app takes one
  only while it is not paired.
- The iOS tests can run in the same simulator, before or after (`GOOKO_TEST_SIM_NAME=<its name> scripts/ios-test.sh`): their
  app is another one beside the demo's, always in English. The simulator's appearance, text size and status bar count for
  them too, as their pictures and heights depend on these, so put back what you changed first: `xcrun simctl ui <udid> appearance light`,
  `xcrun simctl ui <udid> content_size large`, `xcrun simctl status_bar <udid> clear`.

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
