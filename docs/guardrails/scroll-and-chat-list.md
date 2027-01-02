# Scroll and chat list

## Scope

Read this before changing how a conversation scrolls or lays out its rows:

- Desktop: `apps/desktop/src/views/Conversation.tsx` and, under `apps/desktop/src/views/conversation/`,
  `chatScroll.ts`, `glide.ts`, `readerPlace.ts`, `anchorKeeper.ts`, `settleAnchor.ts`, `useReaderScroll.ts`,
  `renderWindow.ts`, `scrollMemory.ts`, `turnMemo.ts`.
- iOS: `ChatDock.swift` in `apps/ios/Gooko/Features/Chat/` and, in its `List/`, `ChatHistoryController.swift`,
  `ChatReader.swift`, `ChatListLayout.swift`, `ChatScroll.swift`, `ChatUpdateGate.swift`, `ChatRowChange.swift`,
  `ChatTextSelection.swift`.

## Vocabulary

- **Following and reading.** Following: new content keeps the list at the bottom. Reading: the row the reader looks at
  stays where it is. Desktop holds this in `ChatScroll.place` (`readerPlace.ts`), iOS in `ChatReader.Mode`:
  `following`, `reading`, `jumping`.
- **In hand (iOS, `ChatReader.inHand`).** From the first drag to the end of its fling, or until the list is sent
  elsewhere. Only then does where a scroll is, or ends, say whether the reader follows or reads.
- **Holding (iOS, `ChatReader.holding`).** A message has its menu open or some of its text selected: updates keep the
  page still, at the bottom too.
- **Reader scroll (`useReaderScroll`).** Whether the current `scroll` event is the reader's: a wheel up, an up key
  outside a text field, or a drag with the primary button. Rows growing and the browser's own scroll anchoring also
  fire `scroll`; those are not the reader's.
- **`AnchorKeeper`.** A desktop React class component that renders nothing. It reads the DOM in
  `getSnapshotBeforeUpdate` and corrects `scrollTop` in `componentDidUpdate`, for the two cases Chromium's scroll
  anchoring does not cover: older rows prepended at `scrollTop` 0 (`capturePrependAnchor`), and the live turn settling
  (`captureSettleAnchor` and `settleShift` in `settleAnchor.ts`).
- **`ChatScroll.hold`.** A correction made as rows commit, looked at again before the frame is drawn. A long message is
  laid out whole, measures itself and folds right after that commit: a place kept by its first height ends up at the
  bottom.
- **Render window (`renderWindow.ts`).** A conversation opened at the bottom with more than `WINDOW_OPEN_OVER` (192)
  entries in memory renders its last `WINDOW_KEEP` (128), then `WINDOW_STEP` (64) more per step as the reader goes up.
- **`prepared` and `displayed` (iOS).** `prepared` holds row layouts computed ahead of the screen, partly off the main
  thread. `displayed` is what cells, heights and menus use. A commit swaps `rows`, `displayed` and
  `listLayout.heights` together.

## Invariants

- **I1 Desktop sibling order.** `<RememberScrollPosition>` renders before the message list: its layout cleanup must
  run while the rows are still in the document. It takes the scroll element itself (`scrollEl`), not a ref, because
  the ref is cleared before that cleanup when `<Activity>` hides the page. `<AnchorKeeper>` renders after the message
  list, so the rows have committed when it restores the reader's place.
- **I2 Desktop thresholds.** With `dist` the distance from the bottom: a scroll unpins only when `isReaderScroll()` is
  true, and one going up does at its first pixel. A distance to cover first would never be covered while steps fold:
  the resize observer goes back to the bottom on every frame. Going down to `dist < 80` pins again. The jump-to-bottom
  control shows when `!scroll.following && dist > 140`. The top fade applies when `scrollTop < 48`.
- **I3 Desktop scroll memory.** `scrollMemory.ts` remembers at most `MAX_SCROLL_MEMORY` (40) conversations. An
  unpinned place is `{ anchorId, offsetTop, seen }`: a row and its offset from the top of the viewport, never a raw
  `scrollTop`, and the newest entry seen before leaving the bottom, after which the way down says that something came.
  Restoring moves `scrollTop` only when the shift is at least 0.5 px. A notification goes to the latest: `showLatest`.
- **I4 Desktop render window alignment.** `startAt` steps back at most `WINDOW_STEP` entries to where a turn begins
  (`opensTurn` in `src/shared/turn-start.ts`: a `user` entry without `answers`, or a `trigger`), the same rule the host
  cuts its snapshots and history pages by. The window never opens in the middle of a turn, and never at a reply to
  questions, which would fold into the turn above. Cut it with `initialRenderFrom` and `revealOlder` only.
- **I5 Desktop pixel limits.** `pnpm test:scroll` runs the real renderer and allows at most `BOTTOM` (2 px) from the
  bottom while following and at most `HOLD` (1 px) of drift for the row being read
  (`apps/desktop/src/scrollLab/main.tsx`). That includes a delayed `entry_updated` that changes a row's height.
- **I6 iOS collection view setup.** `contentInsetAdjustmentBehavior = .never`,
  `automaticallyAdjustsScrollIndicatorInsets = false`, and `topEdgeEffect` and `bottomEdgeEffect` hidden.
- **I7 iOS commit.** A commit that is not a reload runs inside `CATransaction.setDisableActions(true)` and
  `UIView.performWithoutAnimation`. When the offset must move (`ChatScroll.change`) and the anchor is not the bottom, it
  is written through `bounds.origin.y`, so a fling in progress keeps its momentum. `setContentOffset(_:animated: false)`
  is for the bottom anchor, where it also cancels a scroll animation in flight. Read where the list is before its insets
  change: UIKit takes one past its new end back at once. Under a finger (`isTracking`) they move nothing (no test holds this).
- **I8 iOS thresholds.** `nearBottom` 24 in `ChatScroll.swift`; `buttonShowThreshold` 120 and `buttonHideThreshold` 48
  in `ChatHistoryController.swift` (points). `ChatReader.intent` returns `.wait` in `reading` when the list is `moving`
  and the change is not `topOnly`: the commit waits for the scroll to end.
- **I9 iOS anchor order.** With no row held explicitly, the visible rows that start at or below
  `adjustedContentInset.top` come first as anchors. A row cut off at the top edge that grows (a picture learning its
  size) then grows into what is already scrolled past, instead of pushing the text being read down.
- **I10 No full reload while streaming.** Streaming deltas, tool steps and a live draft becoming a stored turn do not
  call `reloadData()` on iOS. `fullReloadCount` counts the calls and the tests hold it steady.
- **I11 Desktop whole pixels.** Line heights and margins of messages come out as whole pixels: a line height is
  written as the pixels wanted over the font size (`calc(24 / 14)`). Chromium's scroll anchoring
  moves by whole pixels, so a fraction in the height of what loads above moves some of the lines being read by a pixel
  and leaves the others (`olderPageArrives` in the scroll lab). A display formula is the exception.
- **I12 iOS text selection.** Rows stay drawn bitmaps: selecting builds `ChatSelectableText` from the row's layout when it
  is pressed, and one `ChatSelectionView` lies on the list at the row's frame, never in a cell. Every commit finds the
  selected words again in the new layout (`ChatTextSelection.follow`) and lets go when they themselves changed. A cell
  shown again starts its code blocks and tables at x = 0 without a scroll event: `cellShown` and `place` read where they
  are. Going to the bottom ends the selection, or the reply coming in would not be followed.
- **I13 A message sent mid-turn changes nothing above it.** It is drawn at the tail as the message it will be, and as it
  is stored no frame is without it and nothing moves. When the answer gives way to it (I4 of `waiting-messages.md`), the
  line of what comes next stands below it from the first frame. The part of the turn above it stays open until the run
  is over (`LiveTurn.after`). A turn folds only under who follows the bottom (`useFolded.ts`, `TurnFolds`: what was
  worked out and is not shown yet does not count); while something opens the browser may hold no row, which could be one
  below it (`anchored`).
- **I14 The list is where it belongs; only its picture glides.** One object moves the list (`ChatScroll` on both; guard
  refuses any other write). Going somewhere puts the list there at once; the messages are drawn as far off as they were,
  and that distance goes to nothing. Desktop plays it in the compositor (`glide.ts`): it moves on while the page is
  busy. iOS counts from `ChatScroll.place` and moves the offset frame by frame: UIKit unmounts rows that only an
  animation still shows, and a list taller than the screen to keep them took twice the memory, for very short commits. A
  change on the way goes on from what is on screen: measured by a row that shows, so what grows above it is no part of
  the way. It goes one way, never past the end. From further than what shows of the list (on iOS without what the bars,
  the composer and the keyboard cover) it is there at once, without a fade: nothing on screen would still be there after
  it. The reader's wheel or finger puts the list where they see it.
- **I15 An older part stays until the latest messages are here.** Sending or going to the bottom from an older part of the
  conversation (`anchorHasNewer`) moves nothing and adds nothing to it. The latest messages, with the one sent, take its
  place in one frame at their end (`leavingFor` in `Conversation.tsx`, `leavesOlderPart` on iOS).
- **I16 On iOS only the person changes following or reading.** Their drag and its fling, the status bar, the bottom
  button, a message sent, a jump, something they open or close, a finger or a menu that stops the list. Near the bottom
  says nothing by itself: content gets shorter, a glide arrives, and UIKit ends scrolls of its own, for one the way back
  of a list that is past its new end (`scrollViewDidEndScrollingAnimation`), also while the list is being sent elsewhere.
  A new way to go somewhere tells `ChatReader` before it moves the list (`go(to:row:ended:)`), and adds itself to `ways`
  in `ChatReaderTests.onlyThePersonDecides`.
- **I17 iOS shows no text before it is drawn.** Texts are bitmaps, and what a change puts on screen is there in the frame
  that shows it. What to draw first follows from where the commit will put the list: `landing` asks the reader and the
  anchor as `commit` does, never a rule of its own (one that took a list at the bottom to stay there drew the end of a
  message just opened, and its top showed blank). What the cache let go since, or a jump met undrawn, `drawOnScreen` draws
  in the same frame, and `drawNow` as a glide brings a row in, with what shows of it by the glide's end; neither does under
  a finger or a fling. A text of many strips takes the place of what showed before it
  once every strip on screen is drawn, not the first one anywhere (`ChatBitmapView.replaceWithStrips`).
- **I18 iOS updates the list once at a time, commit included.** What a commit gives UIKit is the difference between `rows`
  and the new ones, so nothing may replace `rows` from where that is worked out until UIKit has it, or it stops the app
  ("invalid batch updates"). `ChatUpdateGate` is taken from building the rows until the commit is over: `scheduleUpdate`
  in between is noted, and one more update follows. `commit` is only ever the last step of an update, and the only place
  that sets `rows`. A callback needs no check of its own. An update whose commit is put off (`.wait`) does not ask for
  the next one: the end of the scroll does, or it would go round without end.
- **I19 iOS moves by what changed under the messages, not by how much** (`ChatListCover`). One line more or less of what
  is being written is there with the key. The keyboard, the composer and many lines at once take the messages along on
  the system's curve. A bar over the composer moves only who follows, by the list's own glide, together with what
  arrives with it; while the keyboard is on its way, that glide would fall behind, and its height adds to the slide.
  Which of these it is, is asked once (`motion(from:to:)`): the ground under the composer goes by the same answer as the
  list (`beside` of `ChatScroll.resize`). By a rule of its own it was there first, and messages showed below it.
- **I20 On iOS only the keyboard moves the composer, and only the composer the bars over it** (`chatDock`). It hangs by its
  lower edge, in a `geometryGroup` that keeps the keyboard's way apart. They hang on its upper edge inside it, under all that
  animates its height: from outside, that edge is at its end at once. Without a group of their own, one that goes stays put.
- **I21 On iOS one change to the list is one frame.** UIKit sends a frame when the outermost transaction ends, and an
  update may have none around it. So `commit` is one `CATransaction` until all of the change is set, also where a message
  sent begins to fade in (`animateSent`): set after it, the message was at times there in full for a frame first.
- **I22 On iOS the last words of a turn stay where they are as it ends** (`closeUp`). For who follows, what is over them
  slides down to them, and what is under them goes by the list's glide. The offset alone cannot do it: it moves both.

## Before you change it

- [ ] Changed how the desktop conversation scrolls or renders rows? Run `pnpm test:scroll`.
- [ ] Changed anything under `apps/ios/Gooko/Features/Chat/List/`? Run `pnpm verify:ios`.
- [ ] Changed the DOM around a desktop row? Keep `data-row-id` on the row, `data-item-id` on the item and
      `data-final-answer` on the final answer: scroll memory, both anchors and the scroll lab find rows by them.
- [ ] Changed `useReaderScroll.ts`? Keep the `pointermove` handler that ends the drag when `e.buttons === 0`.
      Chromium can drop `pointerup` after a drag on the native scrollbar.
- [ ] Changed a threshold or a window constant? Update this page and the test that names it.

## Pitfalls

- **Chromium does not anchor at `scrollTop` 0.** There `AnchorKeeper` restores the place as an older page is prepended.
- **A key that counts from the start of a turn.** An older page can begin the turn earlier: its segments would all get
  new keys, and what is on screen would be built again and lose what was opened. They go by the server's ids of what was
  said and of the calls.
- **Taking a call to UIKit for silent.** `setContentOffset(_:animated: false)`, also to where the list is, ends a fling
  or a scroll animation, and `scrollViewDidEndDecelerating` or `scrollViewDidEndScrollingAnimation` runs before it
  returns. Where neither is meant, move `bounds.origin.y`. A lab that calls the delegate by hand never meets that: `LabFling` does.
- **Looking at the model instead of the screen.** On iOS an offset inside `UIView.animate` is at its end at once, while
  the screen is on its way. A new animation of the list's insets or offset needs the check for other movers
  (`LabFrame.otherMovers`), which every scenario of the iOS lab makes through `expectCleanFrames`.
- **A test that sends in another order than the app.** The composer adds the message and asks for the bottom before React
  has drawn it. A lab that drew it first passed while a message sent at the bottom popped up, and one sent from far up
  left the picture stuck. `sendEcho` does it in the app's order.
- **Asking whether a text has anything drawn.** Of a long one, a strip far off the screen is something. The lab asks
  `ChatBitmapView.isFilled(in:)` for the part on screen.
- **Leaning on a scroll to load older history.** A conversation whose steps fold into a short turn does not fill the
  window and never scrolls. Older history is asked for as it mounts and when its history or `loadingHistory` changes
  (iOS: near the top, after each commit and after a page that ended without one); the apps keep every request until it
  is answered or its history changes (`clientEarlier.ts`, `EarlierHistory.swift`).

## Tests

- `pnpm test:scroll`: `apps/desktop/scripts/scroll-lab.mjs`, `apps/desktop/src/scrollLab/main.tsx`.
- `pnpm verify`: in `test/`, `conversation-render-window`, `conversation-scroll-memory`, `conversation-settle-anchor`,
  `conversation-rhythm`, `turn-folding` and `turnMemo` (`.test.ts`).
- `pnpm verify:ios`: in `apps/ios/GookoTests/`, `ChatScrollLabTests.swift` and its `+` files (`+Opening`: what opens in
  place; `+Ending`: I22; `+AnyReader`: the rules, random acts), `ChatDockTests` (I19, I20), `ChatReaderTests`,
  `ChatListTests`, `ChatFrameClockTests`, `ChatRowChangeTests` and `ChatTextSelectionTests`.

  The iOS scroll lab steps its own frames (`LabClock`). Its `settle()` waits for every bitmap asked for so far, its
  frames for none: "never blank" says whether a text was asked for ahead of the screen, whatever the machine's speed.
  `LabFrameProbe` sees the first frame that leaves once a commit begins: not before its end (I21).
