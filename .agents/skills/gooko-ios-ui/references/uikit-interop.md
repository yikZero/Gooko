# Gooko iOS Hybrid Architecture: SwiftUI + UIKit/CoreText + Swift 6

Read this only when touching `UIViewRepresentable`, `ChatHistoryController`, `ChatRowLayout*`, `ChatRowCell`,
`PasteableComposerTextView`, the full-screen picture viewer, or `AppState` async flows.

## 1. Choosing SwiftUI vs UIKit

- **Use SwiftUI** for screens, navigation, settings, sheets, toolbars, and short lists (`HomeShellView`, `PairingView`,
  `ConnectionSettingsView`, `NewTaskSheet`, `SessionDetailSheet`, `AttachSheet`).
- **Keep UIKit / CoreText** for the chat timeline (`apps/ios/Gooko/Features/Chat/List/`) and the pasteable multiline
  composer (`apps/ios/Gooko/Features/Chat/PasteableComposerTextView.swift`) where exact scroll-pinning, off-main bitmap
  rendering, and IME/image-paste responder hooks matter.

## 2. `UIViewRepresentable` & `sizeThatFits` Rules

- **Never mutate UIKit view state inside `sizeThatFits`** (e.g., `uiView.isScrollEnabled = ...`). Inside an `HStack`,
  SwiftUI probes `sizeThatFits` with `proposal.width == 0` and `.infinity` before the real width pass; mutating scroll
  or layout state during probes causes layout thrash and scroll resets. Toggle `isScrollEnabled` in `layoutSubviews()`
  and `textViewDidChange(_:)` against real `bounds.width`.
- **Handle probing proposals explicitly**:
  - `proposedWidth <= 0` → return `CGSize(width: 0, height: minHeight)` (never a hardcoded 240pt minimum that overflows
    narrow screens beside sibling buttons).
  - `!proposedWidth.isFinite` → return `CGSize(width: CGFloat.greatestFiniteMagnitude, height: minHeight)`.
- **Never change the first responder inside `updateUIView`**: the keyboard has the page laid out again at once, and in the
  middle of an update that puts the composer where it will be, without the way there ("Cycle detected" in the log). In a
  `Task` after the update (`PasteableComposerTextView`).
- **Observe Dynamic Type live in UIKit**: register `registerForTraitChanges([UITraitPreferredContentSizeCategory.self])`
  on custom `UIView` / `UITextView` subclasses so font metrics and `textContainerInset` update without needing a SwiftUI
  re-render.
- **Exact single-row pill concentricity**: compute vertical `textContainerInset` from `ceil(font.lineHeight)`
  (`topPad = max(8, floor((44 - lineH) / 2))`, `bottomPad = max(8, 44 - lineH - topPad)`) so `top + lineH + bottom`
  never rounds up to 45pt and breaks a 48pt pill's concentric radius.

## 3. CoreText Layout, Dynamic Type & SwiftUI List Performance

- **Derive every UIKit/CoreText control height from scaled typography**:
  - Expand/collapse chips, action buttons, and code-block headers must compute heights from `ceil(font.lineHeight)`
    with a sensible floor (`max(26, ...)` / `max(30, ...)`), and size variable-width controls via `sizeThatFits` rather
    than fixed pixel widths.
  - Keep `ChatLayoutKey` and caches keyed on `contentSizeCategory` so Dynamic Type changes invalidate cleanly.
- **Keep SwiftUI `body` and `.onChange` O(1)**:
  - Never put `.onChange(of: items.map(\.id))` on a long chat list (allocates and diffs `[String]` on every keystroke).
    Use an O(1) key like `DisplayItemsTailKey(count:lastId:)` (`apps/ios/Gooko/Features/Chat/ChatUnseenTracker.swift`).
  - Never save or copy by `.onChange` what must not be lost: SwiftUI runs it a few times before it draws again and leaves
    out the changes after ("tried to update multiple times per frame" in the log). Words were missing in the draft that
    way, and a picture that was up stayed "uploading". State that a store has is read there by the view that shows it, with
    no `@State` beside it (`ComposerDraftStore.written`, `attachments`), and written where it is changed.
  - `.task(id:)` leaves them out as well, and then never starts for the last value. Its id changes once for one cause: what
    follows from a value is worked out from it, not kept in a flag that is set a moment later (`NothingFound`).
  - Never read `ConversationViewModel.turn` in a page: it changes with every few letters of an answer, and the whole page
    with it. Its states (`isAtWork`, `canStop`…) do not (`ChatPageWatchTests`).
  - Bind filtered/sorted collections once at the top of `body` (`let assistants = ...`, `let currentSessions = ...`) and
    use `.contains(where: \.unread)` instead of allocating ID arrays just to check `.isEmpty`.

## 4. Swift 6 Strict Concurrency & `AppState` Async Flows

- **Guard cancellable flows with a monotonic generation counter**: when `cancelPairing()` or a new call supersedes an
  in-flight `Task`, bump a `generation: UInt64` and check `guard self.generation == gen else { return }` in both
  `defer` and `catch` so unwinding cancelled tasks never clobber a newer attempt's state.
- **Check cancellation first in `catch`**: `HappyEyeballsRacer` or closing a socket during cancellation can surface
  `TransportError.noAddresses` / `.disconnected` instead of `CancellationError`. Put `try Task.checkCancellation()` at
  the very top of retry/error `catch` blocks.
- **Watermark optimistic state against server broadcasts**: when clearing flags locally before an RPC settles (e.g.,
  `PendingMarkRead` in `apps/ios/Gooko/App/AppState+ReadState.swift`), record `baselineUpdatedAt`, `inFlight` count, and
  a disconnect `generation`. Only suppress incoming broadcasts with `updatedAt <= baselineUpdatedAt` so genuine newer
  replies are never swallowed, and restore state if the RPC fails while still connected.
- **Avoid `@MainActor` `[weak self]` inside `withTaskGroup`**: Swift 6's region-based isolation checker can reject
  `@MainActor` weak captures inside `group.addTask`; prefer lightweight per-item `Task { [weak self] in ... }` when
  dispatching small batches of `@MainActor` RPCs.

## 5. The Picture Viewer's Way In and Out

`ChatImageViewerController`, with `ImageViewerTravel` and `ImageViewerPictureView`. Only the picture grows; the backdrop
darkens where it is.

- **Core Animation plays it, not the app**: the layers are at the end of the way at once, and additive
  `CASpringAnimation`s add what is left of it. Positions set frame by frame stood still for as long as the main thread was
  busy. What takes over midway begins at the presentation layers (`seen`), never at the pose, which is the end.
- **Nothing large comes in on the way**: a sharper copy of the same picture waits for `rest()`, and so do the neighbors.
  The whole of a tall picture doesn't wait, as its preview is only its top; its layer grows by scale from its top edge, so
  it is not squeezed.
- **Closing still asks every frame where the small picture is** (`followPlace`), as nothing says when a reply or the
  keyboard moves it. It only moves the end of the way.
- **In the transaction whose end counts are only the viewer's own animations**: the system's glass has some that never end,
  and the completion never came.
- **Glass does not fade by itself**: fade a view around it, and keep that above 0 until the way is over, or the glass is
  gone in the first frame.
- **Not the system's zoom transition** (`preferredTransition = .zoom`, tried on iOS 27.2): its black page grows out of the
  small picture as a card and lets the chat through at first, and on closing the picture lies over the top bar. A
  `dimmingColor` of black leaves the card's shadow, and keeps the chat dark while a finger drags the picture.

## 6. Words in a Picture

`ImageViewerText` (VisionKit). What its documentation does not say, seen on iOS 27.2:

- **Nothing of it while the picture moves**: reading goes on outside the app, but putting its result on the picture takes
  the main thread a whole frame. It waits for a picture at rest (`readText`), and a picture without words gets nothing at all.
- **Cancelling the task does not stop the system**: it reads on for up to a second. So reading begins 250 ms after the
  picture came to rest, and what comes too late is dropped.
- **A tall picture is read in parts**: the system refuses a side of 8192 px or more, and makes the rest so small that it
  finds no words in one some four times as tall as wide.
- **The interaction is not on a `UIImageView`**: of that the system works out itself where the words are and never asks
  `contentsRect(for:)`, and a part's words end up in the wrong place. Nor on an empty view over the picture: the menus'
  previews are taken from the view it is on.
- **The page's gestures come first**, as a picture with words is still one to zoom and close. A finger reaches the system's
  views only on words (`hitTest`); two taps zoom, holding selects. Once the system's button is on, taps on words are its own.
- **The system's button**: hide it with `setSupplementaryInterfaceHidden(_:animated: false)`. The property hides with an
  animation, whose end also hides a button that is shown again by then. Turned on it has a white sign on the app's
  accent color, which is white in the dark, so the picture is `.light` meanwhile; a tint does not help. When the phone
  turns it stays where it was, so the words are taken off and read anew.
- **The simulator reads** once `com.apple.mediaanalysisd` and `com.apple.mediaanalysisd.service` run, which a slim one has off.
  Photos in it does not; a `QLPreviewController` does, and is what to compare with.
