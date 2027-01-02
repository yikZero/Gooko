---
name: gooko-ios-ui
description: Build or change Gooko iOS interface code (apps/ios/Gooko) — screens, sheets, rows, chat list layout, composer, buttons, and copy — following Apple HIG Dynamic Type and Gooko's iOS visual grammar. Use before adding or restyling any view, control, or CoreText layout in the iOS app.
---

# Gooko iOS UI

`pnpm check:ios` runs `swift-format --strict`, `scripts/guard.mjs --scope ios`, `scripts/i18n.mjs check`, and
`scripts/guard-tests.mjs` in under a second. `pnpm verify:ios` adds `xcodegen` and the simulator test suite;
`scripts/ios-test.sh "-only-testing:GookoTests/<suite>"` runs one. `pnpm ios:sim` puts a signed build on a simulator.

Gooko targets **iOS 26.0+** (`apps/ios/project.yml`) and uses Liquid Glass natively (no `#available(iOS 26, *)`
fallback scaffolding needed; this overrides generic SwiftUI skills).

## On-Demand References (Read Only When Relevant)

- **UIKit / CoreText / Swift 6 hybrid rules** (`UIViewRepresentable`, `ChatHistoryController`, `ChatRowLayout`,
  `AppState` async cancellation/optimistic state): read `references/uikit-interop.md` beside this file.
- **Apple's own docs of iOS 26 and Swift 6** (Liquid Glass, toolbars, styled text, concurrency, `AttributedString`), before
  guessing a new API: the Markdown files in
  `/Applications/Xcode.app/Contents/PlugIns/IDEIntelligenceChat.framework/Versions/A/Resources/AdditionalDocumentation`.
- **Online Apple Developer docs**: replace `developer.apple.com` with `sosumi.ai` when fetching docs for older UIKit /
  CoreText / PhotoKit / UserNotifications APIs (plain Markdown instead of JS-rendered HTML).
- Not Xcode's `swiftui-specialist` skill (`xcrun agent skills export`): it wants string catalogs and a type for every
  section, against how this app is built, and says nothing of the chat list, where the bugs come back.

The rules and their numbers (sizes of text, spacing, corners, what a finger can hit) are in `docs/design-system-ios.md`:
read it first. This is how to write them.

## Fixing what flashes, jumps, goes blank or fights a finger

- These come back. `git log` the file first: what was fixed there before, and why that did not hold.
- A fix comes with a test that fails without it: take the fix out once and see it fail. In the chat that is a scenario of
  the scroll lab (`ChatScrollLabTests`), which looks at every frame: `expectHeld`, `expectFollowed`, `expectCleanFrames`.
  Something new that opens in place is a case of `LabOpening`.
- What moves only for a moment is where our bugs are. Do not wait until the screen is still and look then: say what must
  hold in every frame, and check that. A recording's contact sheet can miss a flash of a few frames.
- A simulator says nothing about dropped frames or 120 Hz. Write "not checked for smoothness" and leave it for an iPhone.
- Where no test can see it, leave a rule in its place, a sentence or two: about the chat list in
  `docs/guardrails/scroll-and-chat-list.md`, UIKit in `references/uikit-interop.md`, else here.
- All tests run at once in one app, on one main thread. A sleep is no frame: `CATransaction.flush()` is. Nor is what they
  share (a cache, a notification) yours: wait for the answer you asked for, and let go only of what is your own.

## Typography (Apple HIG Dynamic Type)

- SwiftUI views use `GookoFont` (`apps/ios/Gooko/App/AppTypography.swift`): which text takes which size and weight is the
  table at the top of that file. Use `*Digits` / `.monospacedDigit()` on timestamps, latencies, and counters so ticking
  numbers never jitter layout.
- Chat UIKit/CoreText uses `ChatTypography` (`apps/ios/Gooko/Features/Chat/List/ChatTypography.swift`).
- Never write raw unscaled `.font(.system(size:))` or `UIFont.systemFont(ofSize:)` in feature views (`scripts/guard.mjs`
  rejects them). In UIKit, scale through `UIFontMetrics(...).scaledFont(for:maximumPointSize:)` and compute control
  heights from `font.lineHeight` (never hardcode heights that clip at Accessibility text sizes).

## Controls, Hit Targets, and Alignment

- Look here before drawing one by hand. What is drawn a second time becomes one of these:

  | For | Use |
  | --- | --- |
  | The main button of a sheet or page; one beside it | `WideButton`; `SheetButtonLabel` in `.buttonStyle(.glass)` (`App/Controls.swift`) |
  | A small capsule in a row or card: gray, ink, or red words for what destroys; with a spinner | `PillButton`, `PillButtonStyle` for other contents (`App/Controls.swift`) |
  | A quiet icon to tap; a word on gray; a secret being typed | `IconButton`, `TagLabel`, `SecretValueField` (`App/Controls.swift`) |
  | A line docked over the composer | `ComposerNotice` (`App/Controls.swift`) |
  | A settings row: icon and name, name and hint, name and value | `SettingsRowLabel` (`RowIcon`), `RowText`, `ValueRow` (`App/Rows.swift`) |
  | A row of a plain list: a name over one line about it | `ListRowText` (`App/Rows.swift`) |
  | A swipe that asks before it removes its row | `AskFirstSwipeButton` (`App/Controls.swift`) |
  | A dot beside a state's words | `StatusDot` (`App/Rows.swift`); what asks for the person: `AlertDot` |
  | Pull to refresh | `.pullToRefresh`, never `.refreshable`: the system can leave its spinner over the first row (`App/PullToRefresh.swift`) |
  | Rows that come, go or move in a list that changes by itself | `.slidingRows` (`App/Interaction.swift`) |
  | What a search page says when nothing is found | `NothingFound` (`App/ScreenLoading.swift`) |
  | Loading, not loaded, what went wrong | `LoadingRow`, `LoadRetryRow`, `ProblemText` (`App/ScreenLoading.swift`) |

- Use `GookoButton` (`apps/ios/Gooko/App/Interaction.swift`) for consistent heights: `heroMinHeight` (36pt in
  `.glassProminent`), `sheetMinHeight` (32pt in sheet action bars), `pillMinHeight` (30pt for inline capsules).
- Every interactive control meets the 44×44pt accessibility floor: `.glass` / `.glassProminent` buttons add system
  padding, while `.plain` / `.borderless` inline pills and icon buttons must wrap their visual shape in a `44pt` frame
  with `.contentShape(Rectangle())` (negative vertical padding is fine when keeping row height compact).
- Corners come from `Radius` (`App/Interaction.swift`); the guard counts numbers given by hand and refuses new ones.
- Icons are Central Icons, from `AppIcon`: `Image(icon:)`, `Label(_, icon:)`, `UIImage(icon:)`, never `systemName` (the guard
  rejects it). VoiceOver does not read them. How to add one is in `App/AppIcon.swift`, their sizes and which are solid in
  `docs/design-system.md` §4.
- Every icon-only button carries an `.accessibilityLabel`.
- Cropped thumbnails (`Image(...).resizable().scaledToFill()`): `.clipShape` only clips drawing, not hit-testing — a
  wide landscape photo will silently steal taps from its left neighbor in an `HStack`. Always place the image inside a
  fixed-size base's `.overlay` with `.allowsHitTesting(false)`, followed by `.clipShape(shape).contentShape(shape)`.
- What a tap reaches in the chat (`ChatNode.tap`) says what is `drawn` of it, and the row dims that under a finger.
- A sheet that sends something stays up until the answer, its fields disabled (`TaskParkSheet`). A refusal is said on it
  and leaves what was typed. Once it has its answer it stays `busy` while it slides away: what comes meanwhile (a link)
  is for the next one, not for a page nobody sees any more.
- What leads to a conversation from elsewhere than a row of the page on screen calls `AppState.go(to:)`, and changes no path
  itself: that one place puts away what lies over the pages (`App/Destination.swift`), by SwiftUI or UIKit, so a new sheet does
  nothing for it. It can be put away at any moment: what is written in it is in the draft store or the conversation as it is
  written. Only while it sends something does it stay, which it says with `sheetClose(busy:refused:)`.
- Never swap font weight on tap/selection (e.g., filter pills stay `GookoFont.secondaryMedium` in both states so
  neighboring chips never jump sideways).
- Put a `.confirmationDialog` on the button that opens it, or on the row for a swipe (a row is then a view with its own
  `@State`), not on the page: iOS 26 opens it beside the view it is on.
- An alert or dialog about one value takes `item:` (Xcode 27, works on iOS 26), not a `Binding(get:set:)` over an
  optional. A `@State` set in `init` has no default as well.
- Section headers go through `gookoSectionHeader(_:)` (a color, as `.muted` is, avoids `List(.plain)`
  double-dimming).
- Alignment axis: section headings, home avatars, rows, messages and the composer start and end `PageMetrics.margin` (20pt) from the
  screen's edges, the bar's own buttons where the system puts them:
  nothing stands left of a title. A row's mark (`RowMarkView`), count or value is at its end, in one column down the list;
  a task's mark stands before its title (`ListRowMark`), in the column where a project has its icon (`ListRowIcon`).
- Lists have no cards: `.gookoList()` with `.gookoLinedRow()` for tasks and projects, a hairline under each from where its
  words begin, and `.gookoListRow()`, without a line, for assistants, search and a chat's history. `GookoForm`, without
  lines, for settings and sheets. Groups are kept apart by white space, titles stand in the bar (inline).
- The app's own bar (`HomeBar`) is at the bottom of every page, chats included. The pill in it is the
  glass of a system segmented control (`HomeBarLens`), and the page changes only once the pill is there. Its room is part of the safe area, so a
  page does nothing for it; do not put a second bar or a `.tabBar` toolbar there.

## Haptics

No test and no simulator feels one: decide which in a function that a test can ask (`SensoryFeedback.turnEnded`), and try
the rest on an iPhone.

- A haptic says what happened: `.success` only for what succeeded, `.error` for what failed, nothing after a Stop that was
  felt as it was pressed. One event has one haptic, and none where the system plays its own.
- It plays in the frame that shows the result: a message sent is felt with its bubble, not when the server answers.

## Contrast, Motion, and Copy

- Never put readable `Text(...)` in `.foregroundStyle(.tertiary)` (`scripts/guard.mjs` rejects it; dark-mode OLED
  contrast fails WCAG). Use `.muted` for timestamps, subtitles, metadata, and empty states (`.secondary` only on glass, and not on the queue and the pill of background work); reserve `.tertiary` /
  `.tertiaryLabel` for decorative chevrons, arrows, and input placeholders.
- Neutral by default: `.primary`, `.muted` and the app's ink accent, for buttons, selections and error lines too. Which
  color is allowed for what is the table in `docs/design-system.md` §3, with the desktop's values in `Palette`
  (`apps/ios/Gooko/App/Palette.swift`, generated: `pnpm gen`). Never `.blue`, `.orange`, `.green`, `.red`,
  `.accentColor` or `UIColor.link` by hand. The button that confirms or closes a sheet is `ConfirmButton`.
- What asks for the person takes its color from `AlertTone` (`new`, `waiting`, `unpaired`; `ink` for words)
  and its dot from `AlertDot`: in a row's mark (`RowMarkView`, from the server's `mark`; `docs/design-system.md` §3).
  Running state uses `RunningSpinner`. A pull request shows as its number in its state's color (`PrNumberLabel`).
- A `.transition` does nothing without an animation on the value that brings it. A new bar over the composer goes into
  `barsOverComposer` (`ChatView`), or it is gone in one frame.
- A control that changes what it does stays one view, and only what is drawn in it is exchanged (`mainButton` in
  `ChatComposerBar`). With an `if` around whole buttons, both are there for a while, and apart when their place moves
  meanwhile. What takes the finger has the action's `.id`, or a finger down on Stop does what comes after it. `.geometryGroup()` on what moves as one; `.clipped()` on a part that closes, as what leaves it keeps its full
  height while it fades.
- An `.animation(_:value:)` also takes what something else moves in that moment, the keyboard for one. What is moved from
  outside gets a `.geometryGroup()` around the animation, on an edge that stays (`chatDock`, I20 of the guardrail).
- What a chat row shows is ready before the row is on screen: its text drawn (I17 of the guardrail), its pictures loaded
  (`ChatPicturesAhead`, by source, for a row's number changes as older messages come in). A new kind of content that
  takes time belongs there too, not in the cell's first load.
- Respect Reduce Motion: use `.motionTransition(...)` in SwiftUI (`apps/ios/Gooko/App/Interaction.swift`) and skip
  transforms (alpha-only) under `UIAccessibility.isReduceMotionEnabled` in UIKit.
- Sheets with dynamic content or errors wrap content in `ScrollView` (`.scrollBounceBehavior(.basedOnSize)`) and size
  detents dynamically instead of tight fixed heights that clip under errors or large Dynamic Type.
- What a sheet loads is laid out once it is known what there is, and stays while it loads again (`isReady` in
  `SessionDetailSheet`): rows that come one by one push each other about while it slides up.
- **Unified Liquid Glass grammar** (`scripts/guard.mjs` rejects legacy `.regularMaterial` / `.ultraThinMaterial` /
  `Material.bar`, `.presentationBackground` unless marked `// guard: solid-sheet`, and `.scaledToFill()` without
  `.allowsHitTesting(false)`):
  - Floating cards, banners, pills, and composer: `.glassEffect(.regular, in: ...)` (add `.interactive()` when tappable;
    group adjacent glass controls in `GlassEffectContainer`).
  - Floating/sheet buttons: `.buttonStyle(.glass)` / `.buttonStyle(.glassProminent)` (never flat opaque rectangles).
  - Sheets: let iOS 26 render its native translucent Liquid Glass sheet by omitting `.presentationBackground`.
  - UIKit floating pills/buttons: `UIGlassEffect()` / `UIButton.Configuration.glass()`.
- All visible copy goes through `L10n.t` / `L10n.plural` with matching keys in
  `apps/ios/Gooko/Resources/en.lproj/Localizable.strings` and `zh-Hans.lproj/Localizable.strings` (follow
  `.agents/skills/gooko-i18n/SKILL.md`; no `·` between two facts, neither in `.strings` values nor joined in Swift: `docs/design-system.md` §3).
