import Observation
import UIKit
import os

/// The chat history: an upright `UICollectionView` whose rows are laid out off the main thread (Telegram's two-phase
/// layout). It watches the conversation's view model itself, so streaming never re-renders the SwiftUI page.
///
/// Two sets of layouts: `prepared` (computed, possibly ahead of the screen) and `displayed` (what cells, heights and
/// menus use). A commit swaps rows, layouts and heights together, and only when nothing they depend on changed meanwhile.
@MainActor
final class ChatHistoryController: UIViewController, UICollectionViewDataSource, UICollectionViewDataSourcePrefetching,
    UICollectionViewDelegate, UIGestureRecognizerDelegate, ChatRowHost
{
    let appState: AppState
    let viewModel: ConversationViewModel

    /// Assistants whose `@Name` shows as a chip; rows are laid out again when the list changes.
    var mentionTargets: [MentionTarget] = [] {
        didSet { if mentionTargets != oldValue, isViewLoaded { scheduleUpdate() } }
    }
    var bubbleTone: ChatBubbleTone = .session {
        didSet { if bubbleTone != oldValue { syncPaletteIfNeeded() } }
    }

    var onNearBottomChange: (Bool) -> Void = { _ in }
    /// True only when the reader is right at the oldest loaded edge (controls the subtle top spinner pill).
    var onNearTopEdgeChange: (Bool) -> Void = { _ in }
    /// Near the oldest loaded message with everything laid out: time for an older page (the page decides if it can).
    var onNeedOlder: () -> Void = {}
    var onRetry: () -> Void = {}
    var onSendFailed: (String) -> Void = { _ in }
    /// The `Dock.next` call a quick reply was just sent for: its buttons stay away unless the send fails.
    var quickReplySent: String?
    var onSelectText: (ChatPresentedText) -> Void = { _ in }
    /// Nil while there is nothing to reply with (a read-only conversation).
    var onQuote: ((MessageQuote) -> Void)?
    var onOpenQuote: (Int) -> Void = { _ in }
    var onOpenSteps: (ChatStepsModel) -> Void = { _ in }
    /// Says in a word that something was done (copied, saved).
    var onDone: (String) -> Void = { _ in }
    /// The person takes back a message the model has not read, to write it anew or for good.
    var onEditSteer: (QueuedMessage) -> Void = { _ in }
    var onDeleteSteer: (QueuedMessage) -> Void = { _ in }
    var onShown: (() -> Void)?

    let listLayout = ChatListLayout()
    lazy var collectionView = UICollectionView(frame: .zero, collectionViewLayout: listLayout)
    private let topBlur = ChatEdgeBlurView(edge: .top)
    private let bottomBlur = ChatEdgeBlurView(edge: .bottom)
    let floatingDatePill = ChatFloatingDatePill()

    /// Displayed rows, oldest first (chronological), with the layouts cells use.
    private(set) var rows: [ChatRow] = []
    private(set) var displayed: [String: ChatRowLayout] = [:]
    /// Computed layouts by row id, with what they were computed from.
    private var prepared: [String: (key: LayoutKey, layout: ChatRowLayout)] = [:]
    /// Some older rows still to come (the first open shows the newest screenful before laying out the rest).
    private var showingPartial = false

    private(set) var expanded = Set<String>()
    private var palette = ChatPalette.resolve(UITraitCollection.current)

    private let elapsedWake = ChatElapsedWake()
    private let updates = ChatUpdateGate()
    /// After each commit, once rows, heights and offset are final for it (the scroll lab checks the screen there).
    var onCommit: (() -> Void)?
    /// As a commit begins to change what is on screen, and once all of it is set (the scroll lab: no frame leaves between).
    var onCommitting: ((Bool) -> Void)?
    var contextMenuPreview: (indexPath: IndexPath, press: ChatPress)?
    /// The text selected in a message (`ChatTextSelection`).
    private(set) lazy var textSelection = ChatTextSelection(list: self)
    let menuGate = ChatMenuGate()
    /// The steps in the open sheet, which holds them.
    private weak var steps: ChatStepsModel?
    private var menuOpen = false
    private var lastWidth: CGFloat = 0
    private var insets = ChatListCover()
    /// What the list has made room for: `insets`, but while a message has its menu open.
    private var applied = ChatListCover()
    /// The bars and the composer have been measured once. The first measure is set at once, not slid in like a keyboard:
    /// a chat swapped in place (the title menu, no push to hide it) would otherwise rise from below.
    private var insetsMeasured = false
    /// Main-thread work per update, for Instruments (os_signpost intervals "prepare" and "commit").
    private static let signposter = OSSignposter(subsystem: "gooko.chat", category: "list")

    /// Following the bottom, reading, gliding back or jumping: what each change keeps still (`ChatReader`).
    var reader = ChatReader()
    /// Inside `commit`, until all of the change is set: its own offset changes are not the reader scrolling.
    private var isCommitting = false { didSet { onCommitting?(isCommitting) } }
    /// Moves the list, and knows where it belongs.
    private(set) lazy var scroll: ChatScroll = {
        let scroll = ChatScroll(list: collectionView, layout: listLayout, clock: clock)
        scroll.onArrived = { [weak self] in self?.moveEnded() }
        scroll.onPut = { [weak self] in
            self?.updateStrips(force: true)
            self?.drawOnScreen()
        }
        return scroll
    }()

    /// Asked to go to the bottom from an older part of the conversation: nothing moves until the latest messages are here,
    /// and then they fade in at their end.
    private var goesToLatest = false

    /// A glide stops short (a finger, a jump, a menu): the reader is where they see the list.
    private func stopGlide() {
        guard scroll.isGliding else { return }
        scroll.stop()
        reader.tookOver(nearBottom: scroll.isNearBottom)
    }

    /// The reader's drag or fling came to its end.
    private func scrollEnded() {
        cameToRest(flush: reader.scrollEnded(nearBottom: scroll.isNearBottom))
    }

    /// A glide arrived, or UIKit ended a scroll of its own (it also takes a list that is past its end back there).
    private func moveEnded() {
        cameToRest(flush: reader.moveEnded())
    }

    private func cameToRest(flush: Bool) {
        reportEdges()
        floatingDatePill.scheduleHide()
        // A turn that is over waited for its reader to follow again.
        if flush || (foldsWait && reader.sticksToBottom) { scheduleUpdate() }
    }
    private(set) var nearBottom = true
    private var nearTop = false
    private(set) var nearTopEdge = false
    /// Counts full `reloadData()` calls (used in tests to verify streaming transitions stay incremental).
    private(set) var fullReloadCount = 0
    private var lastStatus: ConnectionStatus?
    private weak var previousPopGestureDelegate: (any UIGestureRecognizerDelegate)?
    private weak var previousContentPopGestureDelegate: (any UIGestureRecognizerDelegate)?
    private var lastKeyboardAnim: (duration: TimeInterval, options: UIView.AnimationOptions, at: CFTimeInterval)?

    private typealias LayoutKey = ChatLayoutKey
    func preparedLayout(_ row: String) -> ChatRowLayout? { prepared[row]?.layout }
    private var folds = TurnFolds()
    /// A turn is over and has not folded: its reader looks at it, or holds it.
    private var foldsWait = false
    private var places: [String: String] = [:]

    /// The list's own animations run on it: the display's frames, a stepped clock in the scroll lab.
    let clock: ChatFrameClock

    init(appState: AppState, viewModel: ConversationViewModel, clock: ChatFrameClock = DisplayFrameClock()) {
        self.appState = appState
        self.viewModel = viewModel
        self.clock = clock
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .clear
        collectionView.backgroundColor = .clear
        collectionView.contentInsetAdjustmentBehavior = .never
        collectionView.automaticallyAdjustsScrollIndicatorInsets = false
        collectionView.keyboardDismissMode = .interactive
        collectionView.addGestureRecognizer(KeyboardDismissTap())
        collectionView.alwaysBounceVertical = true
        collectionView.scrollsToTop = true
        collectionView.showsVerticalScrollIndicator = true
        // The controller hosts full-screen under SwiftUI bars/composer via `.ignoresSafeArea()` and renders exact
        // progressive blurs sized to `insets`; disable built-in edge effects to avoid double-blurring.
        collectionView.topEdgeEffect.isHidden = true
        collectionView.bottomEdgeEffect.isHidden = true
        collectionView.dataSource = self
        collectionView.prefetchDataSource = self
        collectionView.delegate = self
        collectionView.register(ChatRowCell.self, forCellWithReuseIdentifier: ChatRowCell.reuseId)
        view.addSubview(collectionView)
        view.addSubview(topBlur)
        view.addSubview(bottomBlur)
        view.addSubview(floatingDatePill)
        palette = ChatPalette.resolve(traitCollection, bubbleTone: bubbleTone)
        registerForTraitChanges([
            UITraitUserInterfaceStyle.self, UITraitAccessibilityContrast.self, UITraitPreferredContentSizeCategory.self,
        ]) { (self: ChatHistoryController, _) in
            self.syncPaletteIfNeeded()
        }
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(keyboardWillChangeFrame(_:)),
            name: UIResponder.keyboardWillChangeFrameNotification,
            object: nil
        )
        observeViewModel()
        observeConnection()
    }

    @objc private func keyboardWillChangeFrame(_ note: Notification) {
        let duration = (note.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? TimeInterval) ?? 0.25
        let rawCurve = (note.userInfo?[UIResponder.keyboardAnimationCurveUserInfoKey] as? UInt) ?? 7
        let options = UIView.AnimationOptions(rawValue: rawCurve << 16).union([
            .beginFromCurrentState, .allowUserInteraction,
        ])
        lastKeyboardAnim = (duration: duration, options: options, at: CACurrentMediaTime())
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        syncPaletteIfNeeded()
    }

    private func syncPaletteIfNeeded() {
        let resolved = ChatPalette.resolve(traitCollection, bubbleTone: bubbleTone)
        guard resolved != palette else { return }
        palette = resolved
        scheduleUpdate()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        loadPicturesAhead(collectionView.contentOffset.y)
        // Keep edge and full-screen swipe-back working even when `ChatView` replaces the default back button to show an unread badge.
        if let pop = navigationController?.interactivePopGestureRecognizer, pop.delegate !== self {
            previousPopGestureDelegate = pop.delegate
            pop.delegate = self
            pop.isEnabled = true
        }
        if let contentPop = navigationController?.interactiveContentPopGestureRecognizer, contentPop.delegate !== self {
            previousContentPopGestureDelegate = contentPop.delegate
            contentPop.delegate = self
            contentPop.isEnabled = true
        }
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        floatingDatePill.hideNow()
        // Leaving mid-glide (a back swipe may be cancelled): land, not stop short.
        scroll.arrive()
        if let pop = navigationController?.interactivePopGestureRecognizer, pop.delegate === self {
            pop.delegate = previousPopGestureDelegate
            previousPopGestureDelegate = nil
        }
        if let contentPop = navigationController?.interactiveContentPopGestureRecognizer, contentPop.delegate === self {
            contentPop.delegate = previousContentPopGestureDelegate
            previousContentPopGestureDelegate = nil
        }
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        textSelection.clear()
        menuEnded(resume: false)
        picturesAhead.want([])
    }

    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        if gestureRecognizer === navigationController?.interactivePopGestureRecognizer
            || gestureRecognizer === navigationController?.interactiveContentPopGestureRecognizer
        {
            return (navigationController?.viewControllers.count ?? 0) > 1
        }
        return true
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        applyGeometry(frame: view.bounds)
        layoutBlurs()
        if collectionView.bounds.width != lastWidth, collectionView.bounds.width > 0 {
            lastWidth = collectionView.bounds.width
            scheduleUpdate()
        }
    }

    private static let edgeFadeLength: CGFloat = 14
    private static let edgeRestInset: CGFloat = 16
    private func layoutBlurs() {
        let fade = Self.edgeFadeLength
        let topFrame = CGRect(x: 0, y: 0, width: view.bounds.width, height: insets.top + fade)
        // As high as the screen wherever it begins: it only ever moves, and none is missing below on its way up.
        let bottomFrame = CGRect(
            x: 0, y: view.bounds.height - insets.bottom - fade, width: view.bounds.width, height: view.bounds.height)
        if topBlur.frame != topFrame { topBlur.frame = topFrame }
        if bottomBlur.frame != bottomFrame { bottomBlur.frame = bottomFrame }
        if topBlur.fadeLength != fade { topBlur.fadeLength = fade }
        if bottomBlur.fadeLength != fade { bottomBlur.fadeLength = fade }
        let pillSize = floatingDatePill.sizeThatFits(
            CGSize(width: view.bounds.width - 2 * ChatMetrics.sideInset, height: 28))
        floatingDatePill.bounds = CGRect(origin: .zero, size: pillSize)
        floatingDatePill.center = CGPoint(x: view.bounds.midX, y: insets.top + 8 + pillSize.height / 2)
    }

    /// What covers the list now (`ChatListCover`).
    func setInsets(top: CGFloat, bottom: CGFloat, bars: CGFloat = 0, written: CGFloat = 0) {
        let before = insets
        insets = ChatListCover(top: top, bottom: bottom, bars: bars, written: written)
        // The keyboard steps aside for a message's menu and comes back after it: the list waits for that.
        if menuOpen { return motion(from: before, to: insets).animate { self.layoutBlurs() } }
        let animated = insetsMeasured
        if top > 0 || bottom > 0 { insetsMeasured = true }
        applyGeometry(cover: insets, animated: animated)
    }

    /// How everything goes along with a change of the cover. Asked once for each: the list and the ground under the composer
    /// take the same answer.
    private func motion(from before: ChatListCover, to cover: ChatListCover) -> ChatCoverMotion {
        guard view.window != nil else { return .atOnce }
        switch cover.move(from: before) {
        case .atOnce: return .atOnce
        case .glide: return UIAccessibility.isReduceMotionEnabled ? .atOnce : .glide
        case .slide:
            // The finger that drags the keyboard away has the composer with it in every frame.
            guard !collectionView.isTracking else { return .atOnce }
            // In step with the actual keyboard curve.
            let kb = lastKeyboardAnim.flatMap { CACurrentMediaTime() - $0.at < 0.25 ? $0 : nil }
            return .slide(
                duration: kb?.duration ?? 0.25,
                options: kb?.options ?? [.curveEaseOut, .beginFromCurrentState, .allowUserInteraction])
        }
    }

    /// Insets (bars, composer, keyboard, the queue dock) and the list's frame (rotation, split view) change here, and
    /// only here: a following reader keeps the bottom, a reader reading keeps the passage.
    private func applyGeometry(cover: ChatListCover? = nil, frame: CGRect? = nil, animated: Bool = true) {
        let before = applied
        // Keep the first and last messages clear of the stronger upper/lower blur zone without excess blank padding.
        let inset =
            cover.map {
                UIEdgeInsets(
                    top: $0.top + Self.edgeRestInset, left: 0, bottom: $0.bottom + Self.edgeRestInset + 6, right: 0)
            } ?? collectionView.contentInset
        let newFrame = frame ?? collectionView.frame
        guard inset != collectionView.contentInset || newFrame != collectionView.frame else { return }
        applied = cover ?? before
        let stick = (reader.sticksToBottom || rows.isEmpty) && !collectionView.isTracking
        scroll.resize(
            sticks: stick, bars: applied.bars - before.bars,
            motion: animated ? motion(from: before, to: applied) : .atOnce
        ) { [self] in
            if collectionView.frame != newFrame { collectionView.frame = newFrame }
            collectionView.contentInset = inset
            collectionView.verticalScrollIndicatorInsets = UIEdgeInsets(
                top: insets.top + 8, left: 0, bottom: insets.bottom + 8, right: 0)
        } beside: { [self] in
            layoutBlurs()
        }
    }

    // MARK: Observation

    private var wasLoadingHistory = false

    private func observeViewModel() {
        let loadingHistory = withObservationTracking {
            _ = viewModel.displayItems
            _ = viewModel.turn
            _ = viewModel.loaded
            _ = viewModel.snapshotTick
            _ = viewModel.pendingNotes
            _ = viewModel.sending
            _ = viewModel.queuedMessages
            _ = viewModel.handoff
            _ = viewModel.dockNext
            _ = viewModel.pendingDecisions
            _ = appState.board.refs
            return viewModel.loadingHistory
        } onChange: { [weak self] in
            Task { @MainActor [weak self] in
                self?.observeViewModel()
                self?.scheduleUpdate()
            }
        }
        // A page request that ended without a page (failed, timed out): still near the top, so ask again shortly.
        // A page that did arrive asks by itself once it is on screen (commit).
        if wasLoadingHistory, !loadingHistory {
            Task { @MainActor [weak self] in
                try? await Task.sleep(for: .seconds(1))
                guard let self, self.nearTop, !self.showingPartial, !self.viewModel.loadingHistory else { return }
                self.onNeedOlder()
            }
        }
        wasLoadingHistory = loadingHistory
    }

    /// Back online: images that failed meanwhile try again.
    private func observeConnection() {
        let status = withObservationTracking {
            appState.connectionStatus
        } onChange: { [weak self] in
            Task { @MainActor [weak self] in self?.observeConnection() }
        }
        // A page asked for offline needs nothing here: AppState keeps it until it can be answered (EarlierHistory).
        if status == .connected, lastStatus != nil, lastStatus != .connected {
            for cell in collectionView.visibleCells {
                (cell as? ChatRowCell)?.rowView.retryFailedImages()
            }
            picturesAhead.retry()
        }
        lastStatus = status
    }

    // MARK: Update pipeline

    private var stepNames = StepNames()
    private var taskRefs: [String: TaskRef] = [:]
    private var rowImageVersions: [String: Int] = [:]
    private var pendingImageKeys: Set<String> = []

    private func makeKey(_ row: ChatRow, width: CGFloat) -> LayoutKey {
        LayoutKey(
            id: row.id, kind: row.kind,
            expanded: row.expansionKeys.filter(expanded.contains),
            width: width, isDark: palette.isDark, highContrast: palette.highContrast, bubbleTone: palette.bubbleTone,
            contentSizeCategory: palette.typography.contentSizeCategory,
            // Only rows a picture has loaded for have a version; skip scanning every other row's text for one.
            imageVersion: rowImageVersions[row.id].map { row.showsImages ? $0 : 0 } ?? 0,
            ownerTodo: row.ownerTodo, quickReplies: row.quickReplies, decisionAnswers: row.decisionAnswers,
            isLatestTurn: row.isLatestTurn, isLive: row.isLive, work: row.work, fold: row.fold, isCut: row.isCut,
            cards: row.cards, pendingNote: row.pendingNote, said: row.said,
            names: row.refNames(stepNames), tasks: prepared[row.id]?.layout.tasks(taskRefs) ?? [],
            mentions: mentionTargets, language: L10n.currentLanguage,
            elapsedSec: row.work?.seconds(at: viewModel.serverNow)
        )
    }

    private func buildRows() -> [ChatRow] {
        // A compaction that came by itself shows only while something waits on it (a running turn, a message sent
        // meanwhile). Of Gooko and long-term assistants the summary is theirs too (docs/memory.md).
        let longTerm = viewModel.isLongTerm
        let outgoing = viewModel.outgoing
        let live = viewModel.isAtWork && !viewModel.showsOlderPart ? viewModel.turn : nil
        let waiting = !viewModel.queuedMessages.isEmpty || !viewModel.handoff.isEmpty || !outgoing.isEmpty
        let items =
            longTerm
            ? viewModel.displayItems.filter { if case .compaction = $0 { false } else { true } }
            : viewModel.displayItems
        let info = appState.conversations.first { $0.id == viewModel.id } ?? viewModel.info
        // Nobody is there to take a note or a quick reply any more.
        let readOnly = info?.isReadOnly == true
        let shownPending = readOnly ? [] : viewModel.pendingNotes
        let next = readOnly ? nil : viewModel.dockNext
        // Not under a finger, nor while the list is on its way: what it folds would move what is looked at.
        let follows =
            reader.sticksToBottom && !scroll.isGoingDown && !collectionView.isTracking && !collectionView.isDragging
            && !collectionView.isDecelerating
        foldsWait = false
        var rows = ChatRow.rows(
            items: items, live: live, now: viewModel.serverNow, organized: viewModel.organizedFirst,
            organizing: (
                viewModel.isOrganizing && (viewModel.isOrganizingByHand || waiting),
                viewModel.turn?.now == .organizing(reason: "overflow")
            ),
            folds: {
                let isFolded = folds.folds($0, isDue: $1, follows: follows)
                if $1, !isFolded { foldsWait = true }
                return isFolded
            },
            atLatest: !viewModel.showsOlderPart, pendingNotes: shownPending,
            // A coding session has no one to name: it takes its notes with the next message.
            assistantName: info?.kind == "session" ? nil : (info?.title ?? "Gooko"), sending: outgoing,
            steers: viewModel.steers, places: places, next: next,
            replySent: next.map { $0.callId == quickReplySent } ?? false)
        for row in rows { for id in [row.id] + row.absorbedIds { places[id] = row.id } }
        // What waits at the tail while the conversation compacts, or for room on the host, says so.
        if viewModel.isOrganizing || viewModel.isQueued {
            for index in rows.indices where rows[index].id.hasPrefix("sending-") {
                rows[index].pendingNote = L10n.t(
                    viewModel.isOrganizing ? "queue.afterCompaction" : "tasks.state.queued")
            }
        }
        return rows
    }

    /// Resolves once the view model's latest change is on screen: no update running or asked for. Changes waiting for the
    /// reader's scroll to end count as settled.
    func settled() async { await updates.idle() }

    /// Builds rows (cheap, main thread), lays out the ones that changed in the background, then commits them while
    /// keeping the reader's position. One update at a time, its commit included; changes during it, and what its commit
    /// makes UIKit call back, coalesce into one more.
    func scheduleUpdate() {
        guard isViewLoaded, collectionView.bounds.width > 0, updates.begin() else { return }
        let signpost = Self.signposter.beginInterval("prepare")
        defer { Self.signposter.endInterval("prepare", signpost) }
        let width = collectionView.bounds.width
        let allRows = buildRows()
        stepNames = StepNames(
            conversations: appState.conversations, assistants: appState.assistants, projects: appState.projects)
        taskRefs = appState.board.refs
        steps?.follow(allRows, names: stepNames, live: viewModel.turn)
        // A first open shows the newest screenful first, then prepends the rest above the visible area
        // (skip partial batching when a search jump target is pending so we never flash the bottom before jumping).
        let showing =
            rows.isEmpty && reader.jumpTarget == nil && allRows.count > 12 ? Array(allRows.suffix(10)) : allRows
        let partial = showing.count < allRows.count

        var missing: [(ChatRow, LayoutKey)] = []
        for row in showing {
            let key = makeKey(row, width: width)
            if prepared[row.id]?.key != key { missing.append((row, key)) }
        }
        elapsedWake.schedule(showing, now: viewModel.serverNow) { [weak self] in self?.scheduleUpdate() }
        let keep = Set(allRows.map(\.id))
        // A message just sent is laid out here (about a millisecond) rather than after a trip through a background task,
        // so it shows in the frame the composer empties. Its text is drawn in the background as before: the bubble fades in
        // while it is (drawing it here would hold this frame for longer than the trip it saves).
        if !missing.isEmpty, missing.count <= 3, missing.allSatisfy({ $0.0.isAtTail }) {
            let scale = traitCollection.displayScale
            for (row, key) in missing {
                let context = ChatLayoutContext(
                    width: width, palette: palette, expanded: expanded,
                    names: stepNames, tasks: taskRefs, mentions: key.mentions, elapsedSec: key.elapsedSec)
                let layout = ChatRowLayoutEngine.layout(row, context: context)
                for text in Self.texts(in: layout) { ChatTextRenderer.shared.render(text, scale: scale) }
                prepared[key.id] = (key.showing(layout.tasks(taskRefs)), layout)
            }
            missing = []
        }
        if missing.isEmpty {
            // A command that prints more, or words that are written below an older part, change nothing that is here.
            if isOnScreen(showing), !partial {
                if nearTop { onNeedOlder() }
            } else {
                commit(showing, partial: partial, keep: keep)
            }
            return updates.end(next: scheduleUpdate)
        }

        let palette = palette
        let expanded = expanded
        let names = stepNames
        let tasks = taskRefs
        let scale = traitCollection.displayScale
        Task.detached(priority: .userInitiated) { [missing] in
            var computed: [(ChatRowLayout, LayoutKey)] = []
            for (row, key) in missing {
                let context = ChatLayoutContext(
                    width: width, palette: palette, expanded: expanded,
                    names: names, tasks: tasks, mentions: key.mentions, elapsedSec: key.elapsedSec)
                let layout = ChatRowLayoutEngine.layout(row, context: context)
                computed.append((layout, key))
            }
            let result = computed
            // With their heights known, so is where the list will be: what shows there is drawn before it goes in, also of rows
            // that did not change (a long message folds, and what was far below it comes up).
            let coming = await MainActor.run { [weak self] in
                self?.coming(
                    showing, partial: partial,
                    laidOut: Dictionary(result.map { ($0.1.id, $0.0) }, uniquingKeysWith: { $1 }))
            }
            for bitmap in coming ?? [] { _ = ChatTextRenderer.shared.renderNow(bitmap, scale: scale) }
            await MainActor.run { [weak self] in
                guard let self else { return }
                let arrivedImageKeys = self.pendingImageKeys
                self.pendingImageKeys.removeAll(keepingCapacity: true)
                for (layout, key) in result {
                    self.prepared[key.id] = (key.showing(layout.tasks(tasks)), layout)
                    if arrivedImageKeys.contains(where: { layout.containsImage(cacheKey: $0) }) {
                        self.rowImageVersions[key.id, default: 0] += 1; self.updates.askAgain()
                    }
                }
                // Commit what was computed only if it still matches (width, appearance, expansion, image sizes):
                // otherwise the next pass recomputes. A turn at work that changed meanwhile still commits its
                // consistent older snapshot, so the answer keeps moving even when each pass is slower than a token.
                let current = self.isCurrent(showing)
                if current.commit {
                    self.commit(showing, partial: partial, keep: keep)
                }
                if !current.exact { self.updates.askAgain() }
                self.updates.end(next: self.scheduleUpdate)
            }
        }
    }

    /// These rows, as they are laid out by now, are what was committed last, and nothing else waits for a commit.
    private func isOnScreen(_ newRows: [ChatRow]) -> Bool {
        !rows.isEmpty && !showingPartial && !goesToLatest && !reader.waitsForCommit && onShown == nil
            && newRows.allSatisfy { displayed[$0.id] === prepared[$0.id]?.layout } && newRows == rows
    }

    /// Whether a computed snapshot may be shown: every row still exists in the view model now, with the same content and
    /// the same width, appearance, disclosures and image sizes. The turn that goes on is the exception to "same content":
    /// an older snapshot of it may show (so the answer keeps moving when layout is slower than the tokens), as long as
    /// everything else about it still matches.
    private func isCurrent(_ snapshot: [ChatRow]) -> (commit: Bool, exact: Bool) {
        let width = collectionView.bounds.width
        let latest = Dictionary(buildRows().map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        var exact = true
        for row in snapshot {
            guard let now = latest[row.id], let prepared = prepared[row.id] else { return (false, false) }
            let key = makeKey(now, width: width)
            if prepared.key == key { continue }
            exact = false
            let sameInputs =
                prepared.key.width == key.width && prepared.key.isDark == key.isDark
                && prepared.key.highContrast == key.highContrast && prepared.key.bubbleTone == key.bubbleTone
                && prepared.key.expanded == key.expanded
                && prepared.key.imageVersion == key.imageVersion && prepared.key.mentions == key.mentions
                && prepared.key.language == key.language
                && prepared.key.contentSizeCategory == key.contentSizeCategory
            guard row.isLive, sameInputs else { return (false, false) }
        }
        return (true, exact)
    }

    /// What an update keeps still, measured before anything moves.
    private enum Anchor {
        case bottom
        /// Candidate rows with each one's top distance from `contentOffset.y`: the first one still present wins.
        case rows([(id: String, distance: CGFloat)])

        var isBottom: Bool {
            if case .bottom = self { true } else { false }
        }
    }

    /// What the change to these rows keeps still. The latest messages take the place of an older part at their end, also
    /// under a finger: what it held is gone.
    private func intent(_ change: ChatRowChange, _ reader: inout ChatReader) -> ChatReader.Intent {
        if goesToLatest, !viewModel.showsOlderPart {
            _ = reader.toBottom()
            return .followBottom
        }
        return reader.intent(
            topOnly: change.topOnly, fingerDown: collectionView.isTracking,
            moving: collectionView.isDragging || collectionView.isDecelerating)
    }

    /// Where the list will be once `newRows` are in: by the rules `commit` goes by, on a copy of the reader.
    private func landing(_ newRows: [ChatRow], partial: Bool, heights: [CGFloat], gaps: [CGFloat]) -> CGFloat {
        var reader = reader
        var intent = intent(ChatRowChange(rows.map(\.id), newRows.map(\.id)), &reader)
        // It goes in later, where the reader is then.
        if intent == .wait { intent = .hold(nil) }
        let tops = ChatListLayout.tops(heights: heights, gaps: gaps)
        // On its way to the bottom, it stops where it shows.
        let stops = intent != .followBottom && scroll.isGoingDown
        let y =
            target(for: snapshot(intent, asShown: stops), in: newRows, tops: tops)
            ?? (stops ? collectionView.contentOffset.y : scroll.place)
        let goes = placeAfter(&reader, rows: newRows, partial: partial, tops: tops.rows, heights: heights, at: y)
        return max(min(goes, scroll.maxY(content: tops.content)), scroll.minY)
    }

    /// The bitmaps on screen or within `prerenderMargin` of it once `newRows` are in, but for those already drawn.
    private func coming(_ newRows: [ChatRow], partial: Bool, laidOut: [String: ChatRowLayout]) -> [ChatDrawable] {
        let layouts = newRows.map { laidOut[$0.id] ?? prepared[$0.id]?.layout }
        let heights = layouts.map { $0?.height ?? 0 }
        let gaps = newRows.map(\.gapAbove)
        let y = landing(newRows, partial: partial, heights: heights, gaps: gaps)
        return undrawn(layouts, tops: ChatListLayout.tops(heights: heights, gaps: gaps).rows, at: y)
    }

    /// The last step of an update, and only that: no other can replace `rows` before UIKit has the change (`updates`).
    private func commit(_ newRows: [ChatRow], partial: Bool, keep: Set<String>) {
        let signpost = Self.signposter.beginInterval("commit")
        let latestArrives = goesToLatest && !viewModel.showsOlderPart
        if latestArrives {
            goesToLatest = false
            scroll.stop()
            _ = reader.toBottom()
        }
        defer { Self.signposter.endInterval("commit", signpost) }
        let oldIds = rows.map(\.id)
        let newIds = newRows.map(\.id)
        let change = ChatRowChange(oldIds, newIds)
        let intent = latestArrives ? .followBottom : intent(change, &reader)
        // Reading mid-fling: changes below the reader (a streaming answer) wait for the fling to end, so the offset is
        // never corrected under a moving finger. Older history at the top goes in at once.
        if intent == .wait { return }
        // Something is held where it is (a finger on the list, a disclosure tapped): the way to the bottom ends here.
        if intent != .followBottom, scroll.isGoingDown { stopGlide() }
        var anchor = snapshot(intent)
        let firstHeight = listLayout.heights.first ?? 0
        let reload = change.unrelated || collectionView.numberOfItems(inSection: 0) != oldIds.count
        let asks = !rows.isEmpty && newRows.asking > rows.asking
        let animates = view.window != nil && !UIAccessibility.isReduceMotionEnabled
        let end = intent == .followBottom && !latestArrives && !reload && animates ? turnEnd(in: newRows) : nil
        // New rows at the end of a followed list (a message sent or stored, the turn's working block), what a reply
        // then asks of the person, and the line that comes or goes under a turn as it ends, glide in from below; everything
        // else lands in this same layout pass, before any cell is laid out where it will not stay.
        let glides =
            intent == .followBottom && !latestArrives
            && (scroll.takesAlong
                || !reload && (change.same ? asks || end?.movesBelow == true : change.prefix > 0) && animates)
        // All of it is one frame. UIKit sends one as soon as the outermost transaction is over, and here none may be open
        // around this: what comes after that, as where a message sent begins to fade in, would be a frame late.
        CATransaction.begin()
        // Where the rows show that it goes on from.
        if glides { scroll.endAnimations() }
        let shown = glides && !rows.isEmpty ? end.map(snapshot(of:)) ?? snapshot(.hold(nil), asShown: true) : nil
        let endTops = end == nil ? [:] : shownTops()
        let isPastEnd = collectionView.contentOffset.y > scroll.maxY + 0.5 || end?.movesBelow == true
        isCommitting = true

        // Before any layout or offset change: a scroll callback during this commit must already see it.
        showingPartial = partial
        // The rest follows now that this part goes in; one put off (above) goes in when the scroll ends.
        if partial { updates.askAgain() }
        rows = newRows
        folds.shown(newRows)
        displayed = Dictionary(
            uniqueKeysWithValues: newRows.compactMap { row in prepared[row.id].map { (row.id, $0.layout) } })
        listLayout.heights = newRows.map { displayed[$0.id]?.height ?? 0 }
        listLayout.gaps = newRows.map(\.gapAbove)
        // A page of older messages may bring the start of the turn that was first: it goes above what was read of that.
        if case .rows(let candidates) = anchor, let first = oldIds.first, newIds.first != first,
            let index = newIds.firstIndex(of: first)
        {
            let grew = listLayout.heights[index] - firstHeight
            anchor = .rows(candidates.map { ($0.id, $0.id == first ? $0.distance - grew : $0.distance) })
        }
        // Selected text stays where it is on screen, also when something above it in its own message grew or folded.
        let selectedRow = textSelection.rowId
        let moved = textSelection.follow()
        if case .rows(let candidates) = anchor, let row = textSelection.rowId, candidates.first?.id == selectedRow {
            anchor = .rows([(row, candidates[0].distance - moved)] + candidates.dropFirst())
        }

        let tops = ChatListLayout.tops(heights: listLayout.heights, gaps: listLayout.gaps)
        let target = self.target(for: anchor, in: rows, tops: tops)
        // An end that comes closer (steps folding) is where the list is then. Only the keyboard going down, or a line gone
        // from under the last words, leaves it past the end for a moment.
        let from = shown.flatMap { self.target(for: $0, in: rows, tops: tops, pastEnd: isPastEnd) }
        if reload {
            fullReloadCount += 1
            scroll.change(to: target, from: from, atBottom: anchor.isBottom, reload: true) {
                collectionView.reloadData()
            }
        } else {
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            UIView.performWithoutAnimation {
                scroll.change(to: target, from: from, atBottom: anchor.isBottom, reload: false) {
                    let deleted = change.deleted
                    let inserted = change.inserted
                    if deleted.isEmpty, inserted.isEmpty { return listLayout.invalidateLayout() }
                    collectionView.performBatchUpdates {
                        if !deleted.isEmpty { collectionView.deleteItems(at: deleted) }
                        if !inserted.isEmpty { collectionView.insertItems(at: inserted) }
                    }
                }
                for indexPath in collectionView.indexPathsForVisibleItems {
                    if let cell = collectionView.cellForItem(at: indexPath) as? ChatRowCell {
                        configure(cell, at: indexPath.item)
                    }
                }
            }
            CATransaction.commit()
            if reader.sticksToBottom, !change.topOnly { animateSent(change.inserted) }
            if let end { closeUp(end, from: endTops) }
        }
        if case .rows = anchor { reader.held(nearBottom: scroll.isNearBottom) }

        textSelection.place()
        updateStrips(force: true)
        let reveal = reader.committed()
        if !partial, let jumpId = reader.jumpTarget, let resolved = resolvedRowId(for: jumpId, in: rows) {
            scrollToRowAndPulse(id: resolved)
        } else if let reveal {
            revealTop(of: reveal)
        }
        drawOnScreen()
        prepared = prepared.filter { keep.contains($0.key) }
        reportEdges()
        renderAhead(force: oldIds != newIds, scrolled: false)
        isCommitting = false
        CATransaction.commit()
        // Still near the oldest message once a page is on screen: ask for the next one.
        if nearTop, !partial { onNeedOlder() }
        onCommit?()
        if !newRows.isEmpty || viewModel.loaded {
            onShown?()
            onShown = nil
        }
    }

    /// Distance from bottom before showing the floating scroll-to-bottom button (avoids popping up on small nudges).
    private static let buttonShowThreshold: CGFloat = 120
    /// Hysteresis distance to hide the button smoothly as the reader scrolls back near the bottom.
    private static let buttonHideThreshold: CGFloat = 48

    /// The anchor for an intent, from the rows as they are on screen now.
    /// `asShown`: with their tops where a glide shows them, else where they will be.
    private func snapshot(_ intent: ChatReader.Intent, asShown: Bool = false) -> Anchor {
        guard case .hold(let held) = intent, !rows.isEmpty else { return .bottom }
        let offset = asShown ? collectionView.contentOffset.y : scroll.place
        if let held = held ?? textSelection.heldRow ?? scroll.rowAhead,
            let index = rows.firstIndex(where: { $0.id == held }),
            let frame = listLayout.frame(at: index)
        {
            return .rows([(held, frame.minY - offset)])
        }
        let visible = collectionView.indexPathsForVisibleItems.map(\.item).sorted()
        let candidates = visible.compactMap { index -> (id: String, distance: CGFloat)? in
            guard rows.indices.contains(index), let frame = listLayout.frame(at: index) else { return nil }
            return (rows[index].id, frame.minY - offset)
        }
        // Nothing on screen to hold (not laid out yet): the offset stays.
        // Rows that start below the top bar first: the reader reads those. A row cut off at the top edge growing (a picture
        // learning its size, larger text) then grows into what is already scrolled past instead of pushing them down.
        let readTop = collectionView.adjustedContentInset.top
        let ordered = candidates.filter { $0.distance >= readTop } + candidates.filter { $0.distance < readTop }
        return .rows(ordered)
    }

    /// The last words of a turn that is over, where they end on screen now.
    private func snapshot(of end: TurnEnd) -> Anchor {
        guard let index = rows.firstIndex(where: { $0.id == end.row }), let frame = listLayout.frame(at: index) else {
            return snapshot(.hold(nil), asShown: true)
        }
        return .rows([(end.row, frame.minY + end.bottoms.was - end.bottoms.now - collectionView.contentOffset.y)])
    }

    /// Where the offset goes for an anchor, from the new heights (before the collection view lays anything out).
    /// `pastEnd`: it may show past the end for a moment, on its way back there.
    private func target(
        for anchor: Anchor, in rows: [ChatRow], tops: (rows: [CGFloat], content: CGFloat), pastEnd: Bool = false
    ) -> CGFloat? {
        let maxY = scroll.maxY(content: tops.content)
        switch anchor {
        case .bottom:
            return maxY
        case .rows(let candidates):
            for candidate in candidates {
                guard let id = successor(of: candidate.id, in: rows),
                    let index = rows.firstIndex(where: { $0.id == id })
                else { continue }
                return max(min(tops.rows[index] - candidate.distance, pastEnd ? .infinity : maxY), scroll.minY)
            }
            return nil
        }
    }

    // MARK: Commands

    func scrollToBottom() {
        textSelection.clear()
        if viewModel.showsOlderPart || goesToLatest {
            stopGlide()
            // Not when it stays what is on screen (offline).
            if !viewModel.anchorHasNewer { goesToLatest = true }
            return
        }
        let flush = reader.toBottom()
        // On its way before what was put off goes in: that would put it there at once.
        scroll.toBottom()
        if flush { scheduleUpdate() }
        reportEdges()
    }

    /// Scrolls smoothly to center a specific row (used by global & in-conversation search jump) and flashes a subtle highlight.
    func jumpToRow(id: String) {
        stopGlide()
        goesToLatest = false
        // A search finds the words folded over an assistant's message too.
        let opens =
            expanded.insert(ChatRow.saidKey(id)).inserted && rows.contains { $0.id == id && !$0.said.isEmpty }
        if !opens, !updates.isUpdating, !showingPartial, let resolved = resolvedRowId(for: id, in: rows) {
            scrollToRowAndPulse(id: resolved)
        } else {
            reader.jump(to: id)
            scheduleUpdate()
        }
    }

    private func scrollToRowAndPulse(id: String) {
        guard let index = rows.firstIndex(where: { $0.id == id }),
            let frame = listLayout.frame(at: index)
        else { return }
        go(to: jumpPlace(of: frame), row: id) { [weak self] in
            guard let self else { return }
            // Look up the live cell by row ID (not captured index) so concurrent history prepends never highlight the wrong cell.
            if let cell = self.collectionView.visibleCells.compactMap({ $0 as? ChatRowCell }).first(where: {
                $0.rowView.currentRowId == id
            }) {
                cell.pulseHighlight()
            }
        }
        reportEdges()
    }

    /// Takes the reader to a row. At the bottom, they follow what comes next.
    func go(to y: CGFloat, row: String, ended: (() -> Void)? = nil) {
        // Said before the list moves: what it ends to go there (a fling, UIKit taking it back to its end) is over then.
        let flush = reader.landed(atBottom: scroll.isNearBottom(scroll.clamped(y)))
        scroll.go(to: y, row: row, ended: ended)
        if flush { scheduleUpdate() }
    }

    // MARK: Data source

    func collectionView(_: UICollectionView, numberOfItemsInSection _: Int) -> Int {
        rows.count
    }

    func collectionView(_ collectionView: UICollectionView, cellForItemAt indexPath: IndexPath) -> UICollectionViewCell
    {
        let cell =
            collectionView.dequeueReusableCell(withReuseIdentifier: ChatRowCell.reuseId, for: indexPath) as! ChatRowCell
        configure(cell, at: indexPath.item)
        return cell
    }

    /// Draws the text of rows about to scroll into view, off the main thread.
    func collectionView(_: UICollectionView, prefetchItemsAt indexPaths: [IndexPath]) {
        let scale = traitCollection.displayScale
        for indexPath in indexPaths where rows.indices.contains(indexPath.item) {
            guard let layout = displayed[rows[indexPath.item].id] else { continue }
            guard let frame = listLayout.frame(at: indexPath.item) else { continue }
            let top = collectionView.contentOffset.y - Self.prerenderMargin - frame.minY
            let bottom = top + collectionView.bounds.height + Self.prerenderMargin * 2
            prerender(layout, scale: scale, region: top...bottom)
        }
    }

    private func configure(_ cell: ChatRowCell, at index: Int) {
        guard rows.indices.contains(index), let layout = displayed[rows[index].id] else { return }
        if let frame = listLayout.frame(at: index) {
            cell.rowView.visibleRect = collectionView.bounds.offsetBy(dx: -frame.minX, dy: -frame.minY)
        }
        cell.apply(layout, rowId: rows[index].id, host: self)
        cell.rowView.alpha = rows[index].pendingNote == nil ? 1 : 0.6
    }

    // MARK: Scrolling

    func scrollViewWillBeginDragging(_: UIScrollView) {
        stopGlide()
        reader.dragBegan()
        textSelection.scrollBegan()
        updateFloatingDatePill(show: true)
    }

    func scrollViewDidScroll(_: UIScrollView) {
        // A commit moving the offset before the collection view has laid out the new rows (the content size is still
        // the old one): the commit settles the reader and the edges itself once it has.
        guard !isCommitting else { return }
        // A finger that only rests on the list stops a glide, but does not scroll.
        if collectionView.isTracking { stopGlide() }
        // Not `isTracking`: the scroll indicator and a trackpad drag the list without a finger on it.
        let byFinger = collectionView.isDragging && !collectionView.isDecelerating
        if byFinger || (collectionView.isDecelerating && !scroll.isGliding) {
            reader.scrolled(nearBottom: scroll.isNearBottom, byFinger: byFinger)
            updateFloatingDatePill(show: true)
        }
        reportEdges()
        renderAhead()
        updateStrips()
    }

    func collectionView(_: UICollectionView, willDisplay cell: UICollectionViewCell, forItemAt _: IndexPath) {
        guard let cell = cell as? ChatRowCell else { return }
        cell.rowView.updateVisibleRect(cell.rowView.convert(collectionView.bounds, from: collectionView))
        // A commit does so once it is over: it may lay out where the list does not stay.
        if scroll.isGliding, !isCommitting { drawNow(cell.rowView) }
        textSelection.cellShown(cell.rowView)
    }

    func collectionView(_: UICollectionView, didEndDisplaying cell: UICollectionViewCell, forItemAt _: IndexPath) {
        (cell as? ChatRowCell)?.rowView.leftScreen()
    }

    private var lastStripOffset: CGFloat?

    /// Very large texts and tables are drawn in strips; tell visible rows where the screen is (every 100 pt).
    private func updateStrips(force: Bool = false) {
        let offset = collectionView.contentOffset.y
        if !force, let last = lastStripOffset, abs(offset - last) < 100 { return }
        lastStripOffset = offset
        for cell in collectionView.visibleCells {
            guard let cell = cell as? ChatRowCell else { continue }
            cell.rowView.updateVisibleRect(cell.rowView.convert(collectionView.bounds, from: collectionView))
        }
    }

    private var lastRenderAheadOffset: CGFloat?
    private(set) lazy var picturesAhead = makePicturesAhead()

    /// Draws the text of rows within 2.5 screens of the viewport, off the main thread, so a fast fling meets rows that
    /// are ready (UIKit's own prefetching runs too late for that). Cached layouts are skipped cheaply.
    private func renderAhead(force: Bool = false, scrolled: Bool = true) {
        let offset = collectionView.contentOffset.y
        if !force, let last = lastRenderAheadOffset, abs(offset - last) < 120 { return }
        loadPicturesAhead(offset, scrolled: scrolled)
        lastRenderAheadOffset = offset
        let height = collectionView.bounds.height
        let rect = CGRect(x: 0, y: offset - height * 2.5, width: collectionView.bounds.width, height: height * 6)
        let scale = traitCollection.displayScale
        for attributes in listLayout.layoutAttributesForElements(in: rect) ?? []
        where rows.indices.contains(attributes.indexPath.item) {
            guard let layout = displayed[rows[attributes.indexPath.item].id] else { continue }
            let top = attributes.frame.minY
            // Six screens of a very long text would fill the renderer's cache by themselves.
            let near = offset - Self.prerenderMargin - top
            prerender(
                layout, scale: scale, region: (rect.minY - top)...(rect.maxY - top),
                strips: near...(near + height + Self.prerenderMargin * 2))
        }
    }

    func scrollViewDidEndDragging(_: UIScrollView, willDecelerate decelerate: Bool) {
        if !decelerate { scrollViewDidEndDecelerating(collectionView) }
    }

    func scrollViewDidEndDecelerating(_: UIScrollView) {
        scrollEnded()
        textSelection.scrollEnded()
    }

    func scrollViewDidEndScrollingAnimation(_: UIScrollView) {
        moveEnded()
    }

    func scrollViewShouldScrollToTop(_: UIScrollView) -> Bool {
        // UIKit moves it now, and what arrives on the way does not take it back down.
        scroll.stop()
        reader.toTop(atBottom: scroll.isNearBottom(scroll.minY))
        return true
    }

    func scrollViewDidScrollToTop(_: UIScrollView) {
        scroll.stop()
        updateFloatingDatePill(show: true)
        moveEnded()
    }

    private func reportEdges() {
        let offset = scroll.place
        let distanceFromBottom = scroll.maxY - offset
        let threshold = nearBottom ? Self.buttonShowThreshold : Self.buttonHideThreshold
        let bottom = reader.sticksToBottom || distanceFromBottom <= threshold
        // Trigger 4 screens ahead of the oldest loaded message so normal upward scrolling never hits a ceiling.
        let prefetchDistance = max(collectionView.bounds.height * 4, 2800)
        // Not while a first open shows its newest screenful: the rest is already loaded, just not laid out yet.
        let top = !showingPartial && !rows.isEmpty && offset <= scroll.minY + prefetchDistance
        let atTopEdge = !showingPartial && !rows.isEmpty && offset <= scroll.minY + 120
        if bottom != nearBottom {
            nearBottom = bottom
            onNearBottomChange(bottom)
        }
        if atTopEdge != nearTopEdge {
            nearTopEdge = atTopEdge
            onNearTopEdgeChange(atTopEdge)
        }
        if top != nearTop {
            nearTop = top
            if top { onNeedOlder() }
        }
    }

    // MARK: Native UIContextMenu (upright collection view, crisp per-bubble visiblePath)

    func collectionView(
        _ collectionView: UICollectionView, contextMenuConfigurationForItemsAt indexPaths: [IndexPath], point: CGPoint
    ) -> UIContextMenuConfiguration? {
        guard let indexPath = indexPaths.first, rows.indices.contains(indexPath.item),
            !textSelection.takes(point)
        else { return nil }
        let row = rows[indexPath.item]
        var press: ChatPress?
        var tappedLink: URL?
        let canTakeBack = viewModel.ownSteer(rowId: row.id) != nil
        if let cell = collectionView.cellForItem(at: indexPath) as? ChatRowCell,
            let layout = displayed[row.id]
        {
            let local = cell.rowView.convert(point, from: collectionView)
            let pressed = self.press(at: local, of: row, layout, in: cell.rowView)
            press = pressed
            contextMenuPreview = (indexPath, pressed)
            // Long-pressing an image or a file's chip shows its own actions (never those of a sibling text bubble), but
            // for a message that can still be taken back.
            if !canTakeBack, let imageView = cell.rowView.imageNode(at: local) {
                guard let node = imageView.shownNode else { return nil }
                return UIContextMenuConfiguration(actionProvider: { [weak self] _ in self?.mediaMenu(node) })
            }
            if !canTakeBack, let file = layout.file(at: local) {
                return UIContextMenuConfiguration(actionProvider: { [weak self] _ in self?.fileMenu(file) })
            }
            tappedLink = cell.rowView.link(at: local).flatMap { ChatMention.conversationId(from: $0) == nil ? $0 : nil }
        } else {
            contextMenuPreview = nil
        }
        guard tappedLink != nil || press?.region != nil || row.copyableText != nil || canTakeBack else { return nil }
        return UIContextMenuConfiguration(actionProvider: { [weak self] _ in
            self?.rowMenu(row, link: tappedLink, press: press)
        })
    }

    func collectionView(
        _ collectionView: UICollectionView, contextMenuConfiguration _: UIContextMenuConfiguration,
        highlightPreviewForItemAt indexPath: IndexPath
    ) -> UITargetedPreview? {
        menuGate.began()
        return targetedPreview(for: indexPath)
    }

    func collectionView(
        _ collectionView: UICollectionView, contextMenuConfiguration _: UIContextMenuConfiguration,
        dismissalPreviewForItemAt indexPath: IndexPath
    ) -> UITargetedPreview? {
        targetedPreview(for: indexPath)
    }

    func collectionView(
        _: UICollectionView, willDisplayContextMenu _: UIContextMenuConfiguration,
        animator _: (any UIContextMenuInteractionAnimating)?
    ) {
        textSelection.clear()
        menuOpen = true
        holdStill(true)
    }

    func collectionView(
        _: UICollectionView, willEndContextMenuInteraction _: UIContextMenuConfiguration,
        animator: (any UIContextMenuInteractionAnimating)?
    ) {
        guard let animator else { return menuEnded() }
        animator.addCompletion { [weak self] in
            self?.contextMenuPreview = nil
            self?.menuEnded()
        }
    }

    private func menuEnded(resume: Bool = true) {
        menuGate.ended()
        guard menuOpen else { return }
        menuOpen = false
        // Who follows does so again first: a bar that went under the menu then moves the messages as at any other time.
        let selects = textSelection.isActive || textSelection.isOpening
        if !selects { holdStill(false, resume: resume) }
        setInsets(top: insets.top, bottom: insets.bottom, bars: insets.bars, written: insets.written)
        if textSelection.isActive { return textSelection.menuEnded() }
        if selects { holdStill(false) }
    }

    /// Nothing on screen moves by itself while a message has its menu open or some of its text selected.
    func holdStill(_ still: Bool, resume: Bool = false) {
        if still {
            stopGlide()
            return reader.holdBegan()
        }
        guard reader.holding else { return }
        if reader.holdEnded(nearBottom: scroll.isNearBottom, resume: resume) {
            scrollToBottom()
        } else if foldsWait, reader.sticksToBottom {
            scheduleUpdate()
        }
        if !isCommitting { reportEdges() }
    }

    /// Opens a long message of the person's without moving its top.
    func unfold(_ rowId: String) {
        stopGlide()
        expanded.insert("user:\(rowId)")
        reader.toggled(row: rowId, revealTop: false)
        scheduleUpdate()
    }

    // MARK: ChatRowHost

    func perform(_ action: ChatAction, rowId: String) {
        switch action {
        case .toggle(let key):
            UISelectionFeedbackGenerator().selectionChanged()
            let opening = !expanded.contains(key)
            if opening { expanded.insert(key) } else { expanded.remove(key) }
            stopGlide()
            // The tapped row keeps its top where it is; it grows or shrinks below it. Collapsed from its end, a long
            // message shows its top again rather than whatever is below it.
            reader.toggled(row: rowId, revealTop: !opening && key.hasPrefix("user:"))
            scheduleUpdate()
        case .openSteps(let ref):
            guard let model = ChatStepsModel(ref, rows: rows, names: stepNames, live: viewModel.turn) else { return }
            steps = model
            onOpenSteps(model)
        case .retry:
            onRetry()
        case .copy(let text):
            UIPasteboard.general.string = text
        case .openFile(let file):
            openFile(file)
        case .openConversation(let conversationId):
            openConversation(conversationId)
        case .quickReply(let callId, let label):
            sendQuickReply(label, callId: callId)
        case .openQuote(let seq):
            onOpenQuote(seq)
        }
    }

    func imageLoaded(_ size: CGSize, for source: ChatImageSource) {
        guard source.aspectRatio == nil, ChatImageSizes.shared.record(size, for: source.cacheKey) else { return }
        if updates.isUpdating { pendingImageKeys.insert(source.cacheKey) }
        let affected = prepared.filter { $0.value.layout.containsImage(cacheKey: source.cacheKey) }.keys
        for rowId in affected { rowImageVersions[rowId, default: 0] += 1 }
        let moving = collectionView.isDragging || collectionView.isDecelerating
        if !affected.isEmpty, !reader.putsOff(moving: moving) { scheduleUpdate() }
    }
}
