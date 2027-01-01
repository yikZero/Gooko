# Design system

How the desktop app looks and moves, for anyone changing its interface. `scripts/guard.mjs` and
`pnpm i18n check` check what can be checked; the rest is for review. Some older screens don't follow every rule
yet: bring a screen in line when you work on it, and don't copy what doesn't. The iPhone app shares the colors, the
states and the icons; its own sizes, spacing and corners are in [`design-system-ios.md`](design-system-ios.md).

All tokens and shared controls on one page, in light and in dark (`apps/desktop/src/designSystem/`): `pnpm desktop:dev`,
then <http://localhost:5199/design-system.html> in any browser. A new token or shared control goes there too, and a part
of a conversation whose states are hard to come by (`Receipts.tsx`).

> *Rules are good servants, but poor masters — question them boldly, change them with care.*

## 1. Tone and layout

Black and white, quiet by default: information first, color only when something needs the person. Light and dark are
tuned separately, not inverted. The window is one sidebar, the conversation, and a panel on the right only when one
is open (a session's details); no second sidebar, so a small MacBook screen keeps room for the conversation.
They lie flat, edge to edge: the sidebar on `colors.page`, the rest on `colors.panel`, a single hairline between them.
The sidebar starts with search, then the inbox. It folds away whole (⌘B, or its edge dragged in), and the page slides
over it. A new task starts from ⌘N, search or a project's "+"; it has no row of its own. The iPhone has no button for one: there a task is asked for in a chat.

## 2. Surfaces and shadows

Three levels, no more:

| Level | What | Shadow |
|---|---|---|
| 0 | cards, inputs, triggers, segmented controls | none: a hairline border (`colors.line`) and a slight surface difference |
| 1 | menus, popovers, hover cards, toasts, the command palette | `shadows.pop` (`--gooko-pop-shadow`): a hairline ring and one soft shadow |
| 2 | dialogs | `--gooko-modal-shadow`: the same ring and a deeper soft shadow |

First-run setup is the one screen in two halves: on the left one thing to do at a time, on the panel color, with 32 px
buttons and fields (`lg`) and the main action first; on the right a picture, on
`colors.stage` with `colors.stageWash`, the only tinted ground in the app, as a panel with round corners. On the welcome screen it is what Gooko does, three scenes in turn
(`apps/desktop/src/views/onboarding/WelcomeScenes.tsx`): an ask, the work, one line back. They are about
building a product, in words that need no code, and show only what works with nothing set up but an account. Its icons are the app's own, in
`colors.muted`: a colored one takes the eye from what the scene says. What follows is timed to its cause (a file comes
over once it is found), and under reduced motion the first scene stays, finished. The dark theme's ground is a step
lighter than the page, and the cards on it (`colors.stageCard`) a step lighter still. During setup it is the app's window
filling in (`WorkspacePreview.tsx`), level with the column beside it, and running off the right with all it says kept inside.
The cards of a step are `colors.tray` without an edge, rounded `lg`; a logo in one stands on a white tile.
What a step holds is centered a little above the middle; a fold at its end hangs from it (`shellStyles.hang`), so opening
it moves nothing. A sign-in takes the step's place instead of opening a dialog, and does not ask what it can tell
(`apps/desktop/src/views/settings/loginFlow.ts`).

No new multi-layer `box-shadow`, and no `backdrop-filter` on things shown often (tooltips, rows, chips). Marks drawn
over photos and video, and the dim behind a drawer, use `overlay` in the tokens: they are the same in both themes.

Corners come from `radii`: `xs` 5 for small marks and compact icon buttons, `sm` 7 for chips, rows and fields inside
a card, `md` 10 for cards and panels, `lg` 14 for popovers and hover cards, `xl` 18 for the composer and what docks on
it, `pill` for capsules. An inner corner is no rounder than its container's. Circles are `"50%"`; a 2–3 px corner on a
hairline mark (a progress segment, a highlight) needs no token. The controls in `components/ui` have their
own: a button and a field 6, a text area 8, a menu 12 with 8 on its rows, the list of a select 10 with 6.

**The end of a settings row** (`views/settings/MenuRow.tsx`): a switch, a repair, a sign-in and a confirmation stand there
as controls. Renaming, removing and the like go behind one "···", faint until the pointer is on the row, and under a right
click anywhere on it. A row that leads somewhere has a chevron instead of the "···" and keeps the right click.

## 3. Color and status

- Every color comes from `apps/desktop/src/theme/tokens.stylex.ts`; the guard counts color literals elsewhere
  (a few files that predate the rule may only lose theirs).
- Readable text has a contrast of at least 4.5:1; `colors.muted` is the lightest text color that does. `colors.hint`
  and `colors.faint` are for decoration (icons, chevrons, separators), never for text a person reads (time stamps,
  shortcuts and button labels included).
- A chat's own colors are its person's bubbles and the send button, with Stop in its place or, lighter, beside it
  (`theme/chatColors.ts`). A session's are neutral and
  Gooko's bubbles navy; an assistant's come from one hue, its avatar's or the one its person chose, made deep enough for
  white text in `src/shared/assistant-color.ts`. Nothing else in the window takes an assistant's color.
- Badges: a normal state (connected, signed in, on, the default) gets no colored pill. At most one badge per row;
  counts, paths and other details are plain muted text. Prefer a 6 px status dot and plain text
  (`components/StatusText.tsx`; `dot={false}` for a plain attribute) to a colored badge.
- Two facts on one line are not joined with `·`: a page full of it reads as noise. Ask first whether the second is needed
  there at all. Then give it a place of its own: the end of the row, a column, the second line, the details. What has to
  follow the first is a word or a bracket away (`Extension failed: …`, `app (main folder)`), or a gap of 12 px. A gap is
  nothing to a screen reader: the words it hears have a comma there. `·` stays between a source and the name of something
  in it (`GitHub · acme/app#92`). `scripts/middle-dots.mjs` holds the lines that still have one, and refuses new ones.

**One look, and what another may change.** The app has one, black and white, in light and in dark. Every CSS variable starts with `--gooko-`; `styles/tokens.css` names them by what they do:

| Role | Tokens | In another look |
|---|---|---|
| Tone and grounds | `tone`, `page`, `panel`, `card`, `tray`, `popover`, `raised`, `block-head`, `block-line`, `code-bg`, `composer-*` | set |
| Text, lines, washes | `ink` to `faint`, `line`, `hover`, `select`, `wash`, `chip`, `skeleton` | follow: the tone at some strength |
| Action and accent | `button`, `accent`; `focus` and `accent-soft` follow the accent | set |
| Bubble | `bubble`, `bubble-hover` | set; Gooko's navy and an assistant's hue stay |
| Status | `link`, `ok`, `warn`, `danger`, `merged`, `dot-*` | the same hue: they say something |
| Fixed | `qr-*`, `brand-*`, `link-icon-*`, `overlay` | never |

How its colors are set, after Radix Colors and Tailwind:

- Lightness goes in even steps from ground to ground, in OKLCH, where equal steps look equal.
- The grays hold a trace of a cool hue (286), in light and in dark. More reads as a color, and takes the eye from states.
- What is read lies on white or nearly white.
- Second words have 4.5:1 by WCAG and Lc 50 by APCA. The first is too kind to gray words on black, so in dark the second decides.

So a color that is black or white at some strength is written from `--gooko-tone`, not as `rgba(0, 0, 0, …)`.

The selected row of the sidebar is lighter while another window has the focus (`select-behind`), as in the Finder.

**Neutral by default, on both clients.** A screen where nothing has stopped has no color in it but its links:
unread is ink, and a list of rows shows one color at most, amber.
Black, white and gray carry the order: ink for what is read first and for what can be pressed, muted for the rest.
A color is added only when it says one of these, and it always says the same thing:

| Color | Says | Never for |
|---|---|---|
| Blue: `link` | a link in text | something not read yet, a button, a selection, a switch, focus, an icon, a heading, a list whose rows all open something |
| Amber: `warn`, `dotWait` | it has stopped and goes on only once the person acts: a question, a sign-in, a failed task, setup or check, a merge conflict, a limit reached, a message to send again | a result to look at or a task to finish (nothing is stuck); something that goes on by itself (running, pending, reconnecting) |
| Red: `danger` | a control that destroys something; data lost; a server that no longer knows this device | an error, however it is worded; a failed task; a refused field; decline, stop, cancel |
| Green: `ok` | connected; checks passed; an open pull request; done, for the moment after the click | "saved", "on", "allowed" and other normal states |
| Purple: `merged` | a merged pull request | anything else |

- Buttons, selections, focus, the cursor and the desktop's switches are ink. An error line, a refused form and "could not do X, try
  again" are plain ink too: the words say what went wrong, at the place where it did. An icon beside them may be amber.
- Added and removed lines are green and red: a notation, not an alert.
- One definition: `apps/desktop/src/styles/tokens.css`. `pnpm gen` writes the iOS copy from it (`App/Palette.swift`
  and the app's accent color); `scripts/guard.mjs` fails when the copy is out of date or a color is too faint on the
  grounds of either client. Never `.blue`, `.orange`, `.green`, `.red`, `.accentColor` or `UIColor.link` by hand on iOS.
- What iOS draws by itself keeps the system's colors: a switch, a `.destructive` menu item or swipe, the badge of the
  app icon. Other swipe actions are gray.

A row of an assistant, a session or a project has room for one mark, or none:

| It says | Mark | `RowMark` | Desktop | iOS |
|---|---|---|---|---|
| It goes no further until they act: a question, a failure | amber dot | `needs` | `Dot` `wait` | `AlertTone.waiting` |
| It is at work | gray spinner | `running` | `Spinner` | `RunningSpinner` |
| A new reply, until it is opened or the assistant that got it has told them | gray dot | `new` | `Dot` `new` | `AlertTone.new` |

- A mark is there only when seeing it changes what the person does next. The server picks it, in the order of the table
  (`rowMark`); an app only draws it. The rest has none: their turn (`yours`, which is in the inbox), what is set aside, what is
  done, a draft. A pull request's own colors (`PrMark`, `PrTone`) are its state, not a call for attention.
- Where it sits: at the end of the row, in one column down the list; on the desktop's rows of two lines at the end of the
  second, under the time. On the desktop never before a title: there it reads as another icon of the project. On the iPhone
  a task's stands before its title, in the column the icons of the other rows have, and one without a mark has a faint dot
  there. On the desktop it gives its place to the row's menu under the pointer, and a project whose rows are out of sight
  shows that one of them needs the person, else that one has a new reply (in place of the count); not what only runs. On
  the iPhone a project has no mark: the line under its name says how many wait, run and have a new reply.
- One signal a row. The title beside it keeps its weight and color; a draft's word and a failed pull request's icon are at
  the end only when there is no mark.
- What it says is there in words as well, in the tooltip or for a screen reader (`markWord`).
- Lost pairing (the server no longer knows this device) is red: the banner on the desktop, `AlertTone.unpaired` on iOS.
- Dots take `colors.dot*` (`components/ui/Dot.tsx`); amber is brighter there than `warn`, which is for text. One size in rows
  (6 px, 7 pt on iOS), whatever the color; a larger one on a button.
- A count is plain muted digits, one number a row: beside the inbox, the tasks stopped on the person, the same ones that have
  an amber dot. In the iPhone's bar an icon has a dot without a count: over the tasks amber, over the assistants amber or
  gray, and none while that list is on screen (`AppTab.asks`).
  The badge the system draws on the app icon keeps the system's red.

## 4. Type, spacing, icons and numbers

Sizes: 11, 12, 13, 14, 16 and 20 px (the guard refuses others). Two sizes less than 1 px apart read as one, so there
are no halves.

| Size | For |
|---|---|
| 11 | counts, keycaps, tags, group labels in a menu |
| 12 | what stands second: descriptions, times, paths, small buttons; code and paths beside 13 px text |
| 13 | the app's text: names, rows, fields, buttons, the steps of a turn |
| 14 | messages, the title of a dialog |
| 16 | a heading in a document |
| 20 | the title of a page, a large figure |

A size has its line height, under the same name in `fontSize` and `lineHeight` (`theme/tokens.stylex.ts`): caption 11/16,
small 12/16, code 12/20, body 13/20, title 14/20, input 14/22 (what the person writes, in the composer), message
14/24 (a message, theirs or a reply), heading 16/24, page 20/28. All whole pixels. A line may be as high as the control beside it instead.

**The reading rhythm** of Markdown (between paragraphs and list items, around a heading, a table or code, the indent of a
list) is the `--gooko-prose-…` values at the top of `styles/markdown.css`, on the steps below. A denser text, as in a panel
or a hover card, sets some of them again and repeats no rules.
A conversation, what is docked under it and the composer share one column of 680 px (`layout.columnInset`).
The gray shelf on the composer (`composerStyles.shelf`: what waits to be sent, no account to answer with) holds rows
(`composerStyles.shelfRow`) of 32 px in `body`, 6 px from its edges, with 24 px buttons. Their words start 16 px in, as
the words in the box do from its own edge, and no icon stands before a person's own. A title is over them only when there
is more than one.

**The room between the parts of a conversation** is their parent's to say, so it adds up once: `rhythm.ts` between
messages, the `gap` of `msgAssistant` inside a reply. A part (`NotesLine`, `TurnWork`, `TurnEndLine`, `MessageCopy`,
`Markdown`) has no margin around itself; where one needs more room, the parent hands it down (`repliesXstyle`). The words
that open a part ("Worked for 52s ›") are as high as their line, not as a control, with the 24 px to press laid over
them. They stand together under Conversation on the page of tokens and controls.

**Spacing.** Padding, margin and gap are one of ten steps; the guard refuses other numbers, except in files that predate
the scale, whose count may only shrink.

| Step | For |
|---|---|
| 2 | within a pair: a title over its second line; between the rows of a list |
| 4 | an icon and its label in a chip |
| 6 | an icon and its label in a button or a row |
| 8 | controls in a row; a heading and its card |
| 10 | above and below the words of a row in a card |
| 12 | the sides of a row, a field or a card of text |
| 16 | tabs and what they switch; around a panel |
| 20 | the sides of a dialog |
| 24 | between sections |
| 32 | the end of a page |

Weights: 400, 500 for a name, a title or a button, 600 for the title of a page and headings in a document, nothing
else: in Chinese 600 is hardly heavier than 500. Next to its description a name differs by color (`colors.strong`,
`colors.muted`) before it differs by size, and never by 600.
The interface's own words are never in italics: Chinese has none, and a slant the system makes up is hard to read. What
a person or a model wrote as emphasis keeps them.

**Icons.** Size and line are worked out from the text beside the icon, not chosen:

- An icon is drawn as high as the text, from the top of its tallest letter to the bottom of its lowest:
  `size = font size × height of the text ÷ 0.751`, 0.751 being the part of its box a Central icon fills (the middle one
  of 70). The text is 0.975 em high in Inter and 0.94 em in Noto Sans SC. Buttons in Material (18 px beside 14), Primer
  and Carbon (16 beside 14) come out at 1.00 to 1.05 of this height, their icons filling more or less of the box.
- Its line is as thick as the strokes of the text: `line = 24 × stroke of the text × font size ÷ icon size`, in the 24
  units an icon is drawn in. A stroke is twice the ink's area over the length of its outline, averaged over Latin and
  Chinese: 0.075 em at 400, 0.091 at 500, 0.103 at 600.

| Text | Icon | Size works out at | Line at 400 | at 500 | at 600 |
|---|---|---|---|---|---|
| 11 px | 14 px | 13.8 | 1.41 | 1.70 | 1.94 |
| 12 px | 16 px | 15.1 | 1.35 | 1.63 | 1.85 |
| 13 px | 16 px | 16.4 | 1.46 | 1.76 | 2.01 |
| 14 px | 18 px | 17.6 | 1.40 | 1.69 | 1.92 |
| 16 px | 20 px | 20.1 | 1.44 | 1.74 | 1.98 |
| **Used** | | | **1.5** | **1.75** | **2** |

- `IconSize` in `apps/desktop/src/icon.tsx` holds these sizes, and 12 for what is a sign and not a picture: a chevron
  that opens or leads on, a tick, a cross. Those take line 2 (1.8 beside 12 px text, 1.95 beside 13).
  An icon with no text beside it is 16 in a button, 20 in an empty state, over a picture, or for the outcome of a step. A
  file's mark, a provider's logo and a favicon fill more of their box and are 16.
- The copy and quote buttons under a message stay at 16 (exact 1 px stroke on the 24-unit grid) and stay quieter than the text through muted color and rest opacity.
- **Optical balance lives in the SVG paths, never in mismatched `iconSize` values.** Every 1.5-stroke icon in `icons/central.tsx`
  sits on the 24-unit `.25 / .75` pixel grid (outer edges land on whole pixels): circles fill `18.5 × 18.5` (`2.75..21.25`),
  squares and double-squares pull in to `16.5 × 16.5` (`3.75..20.25`), landscape/portrait silhouettes keep `18.5 × 14.5` /
  `14.5 × 18.5`, and tapered or asymmetric shapes center on their ink centroid. Hand-tuned glyphs are marked `// Optical:` in
  `central.tsx` and verified with the **Blur test** and **Keylines** toggles on `/design-system.html`.
- The line is not set where an icon is used: `icons/svg.tsx` draws 1.5. What has a medium label beside its icon (a
  button, a checked row, a tag) sets `"--gooko-icon-stroke": 1.75` in its own styles. An icon that stands alone, in an icon
  button or on a tile, stays at 1.5 whatever is near it.
- Outlines only, for the page one is on in a navigation too: its row and its label say that.
- An icon beside text takes the color of its text or one step quieter (`colors.muted`), and never a color of its own (§3).
- On iOS the same icons are custom symbols (`AppIcon`, `Image(icon:)`), made from `central.tsx` and `apps/ios/icons.svg` by
  `pnpm gen`. They follow the size and weight of the font they are given, their line with it: 1.75, 2, 2.25, each a
  quarter more than here, which is as thick as the system's own symbols on the same pages. Set the text's own font on
  them, not a size and weight by hand. The 24 units are 1.2 em there, which makes a circle as large as
  Apple's. The keylines above hold, solid icons included; the pixel grid does not, since symbols scale with the text.
  Outlines there too; the solid `…Fill` for the open tab, a state, and the composer's round buttons. What the system draws
  itself stays Apple's: the back button, a row's chevron, App Shortcuts, a notification's buttons.

A number that runs while it is looked at (a timer, a percentage) or stands in a column with others (times, costs, line
numbers) uses `fontVariantNumeric: "tabular-nums"`. One on its own does not (a count, a version, a size, `#123`): every
digit as wide as the widest leaves gaps around a 1. Code and paths use `typography.mono`.

## 5. Motion

- Durations: 0–140 ms for what the person does often (hover, press, menus), 150–220 ms for panels and dialogs,
  320 ms at most, for what crosses the window: `fast` 120, `base` 180, `panel` 220, `slow` 320 (`motion` in the tokens). The easing is `layout.ease`. The command palette takes
  120 ms and closes at once.
- Animate only `transform`, `opacity`, `color`, `background-color` and `border-color`. The guard refuses
  `transition: all` and transitions on `box-shadow`, `width` or `height`: scale a progress bar with
  `transform: scaleX()` instead.
- The sidebar and the panel beside the chat are the exception: they glide as the person opens or closes them, and the
  chat gives them room on the way. What is in them keeps its width. What opens by itself, on arriving at a task, is
  there at once, and a very long chat takes its new width in one step (`views/conversation/usePanelGlide.ts`).
- Gooko's own face on first-run setup's welcome screen is the one exception: it blinks and looks toward the pointer
  (`apps/desktop/src/views/onboarding/GookoFace.tsx`).
- At most one loading indicator in view, and only while something runs. A turn at work shows Gooko's pixel mark
  (a 3×3 grid breathing corner to corner, `components/TurnWork.tsx`) beside a plain label; elsewhere, the spinner.
- What opens under a heading or a row, and the chevron that says so, is `Fold` and `FoldChevron` (`components/ui/Fold.tsx`).
- What moves for as long as something runs moves by `transform` or `opacity`: anything else (`rotate` on an SVG too) restyles
  the page on every frame.
- Every animation has a `prefers-reduced-motion` fallback; on iOS, `accessibilityReduceMotion`. On the desktop,
  `base.css` makes anything that moves arrive at once when reduced motion is on; spinners keep turning, slowly.

## 6. Loading

A skeleton has the shape and height of what it stands for, so nothing jumps when the content arrives. A view in a file
of its own is a `lazyView` (`apps/desktop/src/lazyView.ts`), not React's `lazy`, which holds its fallback for 300 ms
even for code already here; its `fallback` is the same skeleton as its own loading state. Skeletons live in
`apps/desktop/src/views/settings/`: `SettingsSkeletons.tsx` (rows, cards, lists) and `PageSkeletons.tsx` (whole lazy
pages). They appear after 150 ms, so fast loads don't flash.

## 7. Stacking

The app's own layers use the steps of `zIndex` in the tokens (up to 20 inline, for local stacking). Everything that
floats — menus, selects, popovers, tooltips, dialogs, the command palette, the image viewer — is portaled to the end
of `<body>` at `zIndex.overlay` (1000), so a later one stacks over an earlier one by order: a menu opened from a
dialog sits above it. Toasts are at `zIndex.toast` (1100), above all of them. `#root` has `isolation: isolate`, so
nothing inside the window can climb over these. No `<dialog>` top layer: it would cover the portals.

## 8. Styles and components

- Components style themselves with StyleX and the typed tokens. Global CSS is only the entry (`apps/desktop/src/index.css`)
  and its three foundation files: variables (`apps/desktop/src/styles/tokens.css`), the base layer (`base.css`, in `@layer base`
  and `@layer cursor`) and rendered Markdown (`markdown.css`, in `@layer markdown`); don't add more. The layers are declared
  `base, markdown, cursor` ahead of StyleX's, so a component's own StyleX styles win over all three.
- `apps/desktop/src/components/ui/` holds the shared controls, built on Base UI (`@base-ui/react`) where they need
  behavior (focus, keys, floating, dismissal) and on plain elements otherwise. They take `xstyle` for StyleX overrides;
  Base UI's state is styled through a `className` function (`sx()`), not `[data-…]` selectors. A component for one
  feature lives beside the screen that uses it, not here. How to write one: `.agents/skills/gooko-ui/SKILL.md`.
- **What can be selected.** As in a native app, dragging, a double click or ⌘A colors no part of the interface: titles, labels,
  hints, rows, times and states can't be selected (`body` in `base.css`). What a person may want to copy says so with
  `userSelect: "text"`: the conversation, code and changes, a preview, a path, a branch, a version, an address, an error.
  Most of it already does, through what shows it: a field, `code`, `pre`, `role="alert"`, `Markdown`, `HoverCard`, `EmptyState error`,
  `sharedStyles.mono`, `noteError`, `settingsStyles.errorText`. For the rest there is `sharedStyles.selectable`.
  When in doubt, let it be selected: words that can't be copied annoy more than a label that can.
  `userSelect: "none"` is only for what is no words inside such text (line numbers, times). A button can't be selected, but
  for one whose words belong to the text around it, a file or an error: `data-selectable`.
  Behind selected words is `--gooko-selection`, ink at some strength, not the system's blue.
- **Scroll bars** are the system's, in one look set once in `base.css`: thin, a wash of ink (`--gooko-scroll-thumb`), nothing
  behind it, lying over the content and shown only while it scrolls (`apps/desktop/electron/scroll-bars.ts` asks for that
  where a mouse would keep them in view; a Mac set to always show them when the app starts keeps them). A box that scrolls
  says nothing about its bar, unless it has none (`scrollbarWidth: "none"`). `ScrollArea` is for a box whose edges fade.
- A picture and a video open in one kind of dark viewer (`ImageLightbox`, `VideoViewer`): name on the left, close on the right,
  one bar at the bottom, all gone while the pointer rests (`useIdleChrome.ts`). Its pixels and bytes head the "···" menu. The
  bar stands below a video, not on it, as most are screen recordings with something to see at the bottom; only in full screen
  does it lie over the picture.
- A day is picked with `DateField` (a field) or `DatePicker` (any button), a time of day with `ClockField`; in a menu the
  `Calendar` stands in the menu itself. Biome refuses the browser's own date and time fields: their popup cannot be styled.
- A text its styles cut with "…" shows whole under a resting pointer, and one that is not cut shows nothing: `FullText`,
  once per window, finds it by itself. So no `title` that repeats the text; a `title` or a `Tooltip` is for what the text
  does not say, and then `FullText` keeps out of its way. So it does over a glimpse of what a press opens (an assistant's
  last words in the sidebar), marked with an empty `data-tip`.
- A path that can be too long for its line is a `PathText`: it gives up its middle, not its end, which says what file or
  folder it is. Where the name stands first, the folder after it may be cut like any text.
- A file or picture in a chat can be dragged out to the Finder or another app (`fileDragProps`), as its menu's Download would give it.
- Rows a person puts in order themselves (queued messages, the assistants in the sidebar) use `useReorder`: the others make
  room, the row shows faintly where it would land, and ↑ and ↓ for the keyboard, with ⌥ where the arrows alone already go from row to row.
- How a group of settings works, where its rows cannot say it, is an `InfoTip` beside the heading: a few lines on hover, on
  a click or from the keyboard. What one needs in order to choose stays in the open, as the row's hint.
- Controls side by side are one height, and one size is one height: buttons, fields, selects and segmented controls are
  24 · 28 · 32 (sm · md · lg, `controlHeight`). Medium is the usual one: fields, a search that stands alone, the actions
  in a dialog's body and footer. Small is for a settings row's button, a label's own action ("More" beside "Avatar"), a
  control inside a box (a copy button in a link), and a field beside one of those. Large is first-run setup's.
- A card is `Card`: white with an edge, `quiet` (gray, no edge) for what is only read. A list in one is `Card flush` with a
  `CardRow` each: a button when it has `onClick`, with the wash and the focus ring inside; `roomy` is a row of Settings,
  and `RowText` its words: a title, a quieter line under it, or in place of that line what went wrong. The line between two
  rows is half a pixel, from where the words start to where they end; a row draws its own, the first of its parent none.
  The card cuts what reaches out of it, so focus rings in it are `focusRing.inside`.
- A line or two about what is around it, in a box, is a `Notice`; what went wrong there is `Notice problem`, with what a
  server or a provider said as its `detail`. The part of a form that most people leave as it is folds into a `FoldBox`.
- Something of its own that opens beside a button (a calendar, a list with controls) is a `Popover`.
- A control's label and the line under it: `TextField` and `TextArea` have them (`label`, `hint`, `error`); any other
  control goes in a `Field`, which also names it for a screen reader.
- A form’s Save can always be pressed. What is still empty then says so at its own field, the first of them takes the
  focus, and the words go as soon as it is filled in. They stand beside the label (`errorBeside`), so Save stays where it
  was. Only a single field with nothing in it (a new name, a message) leaves its button gray.
- Words to press without a box ("Show all", "Other ways") are a `TextButton`; `open` gives it the chevron of a fold.
- Interface text goes through `useT()` in React components (`useUi()` from `apps/desktop/src/uiText.ts` inside
  `components/ui/`) with a key in `apps/desktop/src/locales/en.json` (`apps/desktop/src/locales/README.md`): short, plain,
  and beginner-friendly, following `docs/i18n.md`, `apps/desktop/src/locales/glossary.json`, and
  `.agents/skills/gooko-i18n/SKILL.md`. Settings page and section headings use `<SettingsPageHeader>` and
  `<SettingsSectionHeader>` (`apps/desktop/src/views/settings/SettingsHeader.tsx`). English uses the typographic
  apostrophe (’) and ellipsis (…); `pnpm i18n check` refuses a straight apostrophe.
- The marks beside links keep their brands’ colors, in their own block at the end of `styles/tokens.css`.
- A link in a reply is medium, and a file's mark in text has a line of 2.25 (`textStrokeWidth`) to go with it; elsewhere
  its line is 1.5. The mark stands on the middle of the letters, with a space before it and never alone at a line's end.
- An assistant named in a reply is its picture and its name, medium like a link (bold in bold text) and in the text's
  color. Its picture is a mark like the others.
- **What stands before words in text stands in a box**, the same for all: `InlineMark` here, `ChatInlineMark` on iOS. The box is
  a square of 13/14 of the text's size, the gap after it 0.28 em (4 pt on iOS), so words under one another begin in one column
  whatever is before them. Its middle is the middle of the capitals and digits, half the cap height; Chinese characters
  have theirs 0.1 pt lower at 17 pt.
- **In the box marks look equally large**, not measure equally wide: a circle fills it, and another shape has about the
  circle's area (its outline without the dents). The outlines of files and tasks are drawn that way on their grid and share
  one `frame`; Trello and Notion, squares that fill theirs, have a smaller one of their own, and the desktop's square
  avatars are 12 in a box of 13. Then blur them: a line of 2.25 keeps an outline nearly as dark as a solid mark. A mark that
  looks off is measured against these; a correction is part of its shape's data (`frame`), never of the place that draws it.
  GitHub's needs none: it is a full circle.
- A file is shown by one mark everywhere (`FileMark` in `apps/desktop/src/components/LinkBrandIcon.tsx`): an
  outline in its kind's color. The shapes are `src/shared/file-icons.json`, which iOS draws too; which kind gets which
  is `src/shared/file-preview.json`.
- **Code** has one line over it wherever it is shown (`CodeHead`: replies, a file, a diff, a script): the language's mark,
  the title in the code font, and copy at the right, on `block-head`. Marks are drawn 12 to 18 px, by how much of their
  square they fill, in a place 14 px wide; a language without one gets the page with brackets.
- A file named in a reply is a link like any other, with its mark before it and no pill. It keeps
  its whole name: several formats share a mark, and an app from before the marks shows only the name.
- A task named in a reply looks the same (`TaskLink`): its title as it is now after the bubble of a conversation, gray like
  a plain page's mark, with a check in it once the task is finished. No other state; the marks are in
  `src/shared/file-icons.json` too. Resting on it shows where it stands: its state, its pull request unless the line names
  it, when it last moved, and the line its row in the inbox has. Every such link has the card, also when there is
  only a state to show: one that comes at times looks broken.
- **A message bubble** shows its text as it was typed, line breaks, indents, numbers and `**` included, as the box it was
  typed in does. Only code in backticks, a closed fenced block, web addresses, `[words](address)` and `@Name` are told
  apart (`typedText.ts`; `ChatTypedText` on iOS; both run `test/fixtures/typed-text.json`). The bubble has a color of its
  own, so a link and a name in it are medium in the text's color, without a mark or an avatar, and code stands on a
  shade of the same ink.
- What a click on a file does and what its menu offers is one hook each (`useFilePreview.ts`, `useFileActions.tsx` in
  `apps/desktop/src/files/`); a new place that shows files uses them rather than its own menu.
- Model providers are shown by their one-color logo in the text color (`components/ProviderMark.tsx`, files in
  `assets/providers/` from models.dev); a provider without one gets the processor icon. Add a logo as a file named
  after the Pi provider id.
- Integrations are shown by their service's logo in its own colors (`views/mcp/IntegrationLogo.tsx`, files in
  `assets/brands/`), 18 px on a white 28 px tile in light and dark; one we do not know gets the first letter of its
  name on the same tile. Which service an integration belongs to is worked out on the device (`src/shared/integration-brand.ts`): never
  fetch a logo or a favicon, it would tell a website what the person has connected.

## 9. Feedback

Say what happened where the person is looking, and only when they can't see it:

1. **Nothing**, when the result shows itself: a deleted row goes, a switch moves, a dialog closes, a card changes.
2. **In place**, when a visible button did it: a copy button turns into a check for 1.5 s (`useCopyFeedback()`).
3. **Beside it**, when something failed where the person is: a dialog's `error` above its buttons (an
   `AlertDialog` whose `onConfirm` rejects shows the reason by itself), the chip of a file that is too
   large or did not upload (`components/AttachmentChip.tsx`), a settings row's own error.
4. **A toast**, for the rest: an action with an undo; something done from a menu or a shortcut, where no button
   changes (copying, a download); a failure or a note from the background or another place with nowhere else to go.
   Toasts appear in place in the bottom right corner, over the composer where the window is too narrow for both; information goes after 2.2 s, errors and toasts with an action after 5 s; the same text
   within 2 s shows once.

## 10. Conversation timeline

A long-lived assistant (`main`, `assistant`) is a continuous conversation that lasts for months; a coding session
(`session`) is a short-lived workbench. Non-human events never compete with the dialogue:

| Surface | Where it sits | What belongs here |
|---|---|---|
| `hidden` | Nowhere in the chat stream | Runtime plumbing and housekeeping: device/language context, memory recall, pre-compaction flush, opening greeting trigger, compaction in long-lived assistants, and notes that only the agent needs (its folder, a project note), in a task too |
| `turn-trigger` | Folded into the following turn’s collapsed `TurnWork` header (e.g. `Background command “Run tests”   Worked for 9s ›`, a gap between the two: how it went is the reply’s to say, and in the head only when the turn ended without one), or one quiet left-aligned line if no turn followed yet | System wake-ups that start a turn (`jobs`, `pr-follow`): never a right-aligned user bubble, and never raw model-facing prompt boilerplate in the headline. Results of delegated work that came back are one of them: `2 tasks reported back   Worked for 1m 20s ›` counts them and names none, since the reply does; one that failed or was stopped is said there all the same. With no reply the line names the task (`Task “Fix login” reported back`). Both open on each report and the way to its task; closed, the pictures the reports show are one row of small ones under the line |
| `quiet-line` | One muted left-aligned collapsible row (`NotesLine`), details one click away | Explicit `/gooko-dream` feedback, a compaction the person asked for in a session (one that came by itself is a step of its turn), routine findings or wake notes without cards |
| `content` | Reader-facing block | Scheduled reports (`gooko-routine-result`), a delegation result that waits on a decision (`RunResultCards`: it stands open, and no turn takes it in) |
| `status` | Actionable strip | Extension errors (`gooko-extension-error`) and interrupted-message recovery |

**Whose words they are.** A dark bubble is the person's, a grey one an assistant's. What stands right-aligned over a
bubble says where it comes from: `From {name}` with the assistant's picture for what it wrote, the quoted passage for a
reply. What an assistant hands on is one message: its brief shows, since that is what the agent works from, and the
person's own words that led to it are folded into the same line (`From {name}   Your words ›`). They open under it as a
dark bubble, whole. Their files stand over the brief, open or not.

**Each thing once.** The reply says which task it is about and what to make of it, the report’s pictures show the
outcome. What began the turn and how the work went (`Task reported back   Worked for 52s ›`) stand over every reply
and open there: one place for it, and nothing moves when a newer turn begins.

**How a turn works: three layers.** They stand at one edge and are told apart by ink, without a mark or a badge, the same
on both apps (`components/TurnWork.tsx`, which `turnWork.ts` tells what stands where):

1. **The head**, muted: how long the turn has been at work, then how long it took, or that it waits for an answer. One
   for everything the agent wrote since the person's message; words alone have none once they are all there is.
2. **What the agent said**, in ink: the text of a reply like any other.
3. **Its steps**, one line under each thing said, muted, also the one the turn is on: at the same edge, in ink it would
   read as one more thing said. The line opens on the steps: in place here, in a sheet on the iPhone.

**Everything is as far from what is above it**, words, steps and answered cards alike: 8 between rows 24 high, and 10
under the head, which is 20 high, so that they look the same. The steps a line opens on are set in 16 and 4 apart, also
from that line: they are what it counts. 8 follow the last of them.

**At work a turn only grows.** Every thing said stays and shows as it is written, also what turns out to be the answer:
nobody guesses which it is. Nothing that shows is taken away or put in the place of something else.

**Over, it folds into its head**, and the answer stands under that. It is the one moment something gets shorter by itself.
Opened again it is what it was, set in 16 behind one line (`colors.line`) down the edge of the head and the answer: from
the first row to the last, past a card that was answered on the way, and the answer stands 12 under it, outside. At work
there is no line: which of its words are the answer is not known yet, and they would have to leap out of it at the end.
For the same reason a turn that was stopped or failed has none until it folds. Who follows the bottom keeps the answer
where it is; who scrolled up to read keeps all of it until they are at the bottom again or leave (`useFolded.ts`). In a
conversation shorter than its window there is nothing above to take the room, and the answer moves up. A turn that was
stopped or failed stays as it is, with the reason under it, until its person goes on. One that gave way to their message
ends there: what comes next has a head of its own below the message, and both fold when the run is over.

- **The line of the step** changes its words in place. Finished steps are counted, two kinds at most, what was changed
  first (`Edited 4 files, ran 2 commands`): what else there was is in what it opens on. Both apps word it alike
  (`test/fixtures/steps-line.json`). At work it says the step: by its name from the moment that is written, for how long
  from ten seconds on, and how many more run beside it; then that the agent thinks, its memory is organized, or which
  retry this is. Which of them it is, the server says (`docs/guardrails/live-turn.md`). Less than half a second of another
  shows as the step before. It is never empty: there is none under words being written, nor under the answer.
- **What cannot be taken back** is said on the line it is counted in, in ink (`Ran 3 commands   Pushes code`). Not where
  the line is the command itself, which says it.
- **The height** changes when something is said or a person opens something, and as the turn folds: not for a step that
  comes or ends, nor for what a command prints.
- **What a person opened** stays open until they close it, also when the turn goes on, ends, or they come back to it. Only
  a thought opened while it is thought closes as it is over, unless they stopped to read in it.
- **A step that failed** is not marked: the agent deals with it, and its details have the error. That one was interrupted
  is in its details too. What went wrong with the turn is said once it gave up: the reason, what its person can do about
  it if there is anything, and "Retry".

**What an agent thought.** It belongs to the step it led to and is quieter than what is said: muted, its emphasis too,
with its Markdown drawn. In a step's details it comes first, as it came first; of a long one the first lines, so the
command stays in sight. A turn that only thought opens on the whole of it. While it is thought, the line of the step says
so and opens on it, in a box that keeps its height and follows the last words.

**How long a step took.** It is said in the step's details from a full second on, the same for a call made inside it; under
a second nothing stands in its place, not even an empty line.

Live operational state (such as running background commands) belongs in the header while it lasts, not in
chat messages. There it is a `HeaderButton`: words beside the icon buttons, as high and as quiet as they are; only the
task's next step is a framed button. Background work stands right after the title and not among the buttons at the other
end, whose widths change as files change and steps come up: there is always the same room before it. It says how many run
and nothing else, in the same words for one and for several (`1 running`): a name would change its width with every
command, and the names are in the list it opens. With nothing running it is not there, whatever the turn does: it fades
out and in, and since nothing stands after it, nothing moves. Only its open list keeps it, saying `Ended` in the same
width. That a command has ended and the assistant has not read how is said in the list only, as the assistant's to do and
never the person's.

**Adding a new event type:** register every new `customType` in `CUSTOM_MESSAGE_POLICIES` and every new
input intent in `INTENT_POLICIES` inside `src/shared/timeline-events.ts` (`scripts/guard.mjs`
fails `pnpm check` if an unregistered one is emitted). System events can never use right-aligned user bubbles.
