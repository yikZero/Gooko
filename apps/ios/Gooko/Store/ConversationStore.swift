import Foundation
import Observation

/// Per-conversation observable view model with O(1) incremental entry projection. Letters of an answer that come close
/// together are drawn together.
@MainActor
@Observable
public final class ConversationViewModel {
    public let id: String
    public private(set) var loaded = false
    public private(set) var epoch: Int?
    public private(set) var mediaRev: Int?
    /// True while showing disk-cached history before a live snapshot arrives on the current connection.
    public private(set) var isFromCache = false
    /// A step of the turn that goes on changes it, and so does each message stored: the list of messages reads it. What the
    /// page goes by is `tail`.
    public private(set) var displayItems: [DisplayItem] = [] {
        didSet {
            let next = DisplayItemsTailKey(displayItems)
            if next != tail { tail = next }
        }
    }
    /// How many there are, and which is the last. Written with `displayItems` and nowhere else.
    private(set) var tail = DisplayItemsTailKey([])
    /// Messages sent from this device that the host has not answered for yet: drawn at once, so a send never waits on the
    /// round trip to appear (`outgoing`, `queueing`).
    public internal(set) var sending: [SendingMessage] = []
    /// The turn that goes on, as the server tells of it. It has the words being written, so whoever reads it is told of
    /// every few letters: that is the list of messages. What is done now is asked of the properties below.
    public private(set) var turn: LiveTurn? {
        didSet {
            let next = turn.map(TurnStage.init)
            if next != stage { stage = next }
        }
    }

    private struct TurnStage: Equatable {
        let id: String?
        /// Nil while it is simply at work, whatever at: a turn goes from a thought to a step and on many times.
        let now: LiveTurn.Now?

        init(_ turn: LiveTurn) {
            id = turn.id
            now =
                switch turn.now {
                case .starting(queued: true), .organizing, .stopping, .closing(answered: true): turn.now
                case .starting, .thinking, .saying, .writing, .working, .asking, .retrying, .closing: nil
                }
        }
    }

    /// Of `turn`, as much as the page tells apart, without the words and the steps. Every state the page shows is read
    /// from here, or all of it (title, composer, bars) is worked out again with each piece of an answer. Written with
    /// `turn` and nowhere else.
    private var stage: TurnStage?
    public private(set) var state: ConversationState = .idle
    public private(set) var total = 0
    public private(set) var unsent: [QueuedMessage] = []
    public private(set) var loadingHistory = false
    public private(set) var pendingDecisions: PendingDecisionBatch?
    /// What the person has filled in of a question card and not sent (`decisionDraft(for:)`).
    var decisionDraft: DecisionDraft?
    /// The card whose answers are on their way, which can be long while offline: not asked again meanwhile, also when the
    /// chat was left and opened again.
    var answeringCallId: String?
    /// The card that has come up by itself: once, on whichever page of this conversation is on screen.
    var presentedDecisionCallId: String?
    /// The sheet with its card is up.
    var isCardUp = false
    var sends = ChatSends()
    /// Changes to the queued messages, for each page of this conversation.
    let queueEditor = ChatQueueEditor()
    /// Something of the person's that is nowhere else: a message on its way, or the key one whose answer never came has to
    /// go again under, not to be there twice, or what a card was filled in with.
    var holdsUnsaved: Bool { sends.hasLost || !sending.isEmpty || holdsAnswer }

    /// The card that still waits is filled in, in part or whole.
    private var holdsAnswer: Bool {
        guard let card = pendingDecisions?.callId else { return false }
        return decisionDraft(for: card) != DecisionDraft(callId: card)
    }
    public private(set) var queuedMessages: [QueuedMessage] = []
    /// Messages the host took that the agent does not have yet (`HandoffMessage`), from any device.
    public internal(set) var handoff: [HandoffMessage] = []
    public private(set) var pendingNotes: [PendingNoteSummary] = []
    /// The quick replies the latest turn offers while a tap still answers it (`Dock.next`).
    public private(set) var dockNext: DockNext?
    public private(set) var pendingSecretRequest: PendingSecretRequest?
    public private(set) var routineSecretNotices: [RoutineSecretNotice] = []
    public private(set) var mcpSignInNotices: [McpSignInNotice] = []
    public private(set) var earliestSeq: Int?
    public private(set) var latestSeq: Int?
    /// True while viewing a historical anchor window (`conversations.history.getAround`) that does not reach the latest live tail.
    public private(set) var anchorHasNewer = false
    /// On its way from that older part to the latest messages: it is still what is on screen until their snapshot comes.
    private(set) var leavesOlderPart = false
    /// What is on screen is an older part of the conversation: nothing at its end is the conversation's end.
    var showsOlderPart: Bool { anchorHasNewer || leavesOlderPart }
    /// What it is, while the list does not have it (`SnapshotPayload.info`, or as it was when it left the list).
    public private(set) var info: ConversationInfo?

    /// Incremented ONLY on newly appended entries or streaming growth (never on `prependHistory`),
    /// so `ChatView` can auto-scroll smoothly without jumping when loading older messages.
    public private(set) var scrollTrigger: UInt64 = 0

    /// Incremented on every snapshot, so `ChatView` can resume paging older history after a resubscribe.
    public private(set) var snapshotTick: UInt64 = 0

    /// The card's own, or an empty one: what was filled in of another card is not about this one.
    func decisionDraft(for callId: String) -> DecisionDraft {
        if let decisionDraft, decisionDraft.callId == callId { return decisionDraft }
        return DecisionDraft(callId: callId)
    }

    /// A turn goes on, from the moment its message is taken until its answer is given: what its agent still does after
    /// that is Gooko's own. Organizing the memory without one is none.
    public var isAtWork: Bool { stage.map { !isAnswered && !($0.now?.isOrganizing == true && $0.id == nil) } ?? false }

    /// For its person the turn is over, though its run is not.
    public var isAnswered: Bool { stage?.now == .closing(answered: true) }

    /// Its memory is being organized, in a turn or without one.
    public var isOrganizing: Bool { stage?.now?.isOrganizing ?? false }

    /// The memory was organized in the turn that goes on, before it said or did anything.
    var organizedFirst: [ProcessStep] {
        guard trailingAssistantEntries.isEmpty else { return [] }
        return trailingCompactions.map {
            .organized(id: $0.id, summary: $0.summary.trimmingCharacters(in: .whitespacesAndNewlines))
        }
    }

    /// The computer has no room for its agent yet.
    public var isQueued: Bool { stage?.now == .starting(queued: true) }

    /// Stop ends the turn or a compaction, and drops what waits. A compaction that came by itself after a turn shows only
    /// while something waits on it, and so does Stop.
    var canStop: Bool { isAtWork || !handoff.isEmpty || isOrganizingByHand }

    /// The person asked for the compaction going on. A long-term conversation's never shows by itself (docs/memory.md).
    var isOrganizingByHand: Bool { stage?.now == .organizing(reason: "manual") && !isLongTerm }

    /// What Stop was pressed for here: a turn by its id, "new" before it has one, "" for what is none.
    private var stoppedHere: String?

    private var stoppable: String { isAtWork ? stage?.id ?? "new" : "" }

    /// Stop was pressed and what it ends has not ended yet, which for a slow one is well after the host's answer.
    var isStopping: Bool { stage?.now == .stopping || stoppedHere == stoppable }

    /// Stop was pressed: shown until the turn has ended (`stopAnswered`).
    func beginStopping() {
        stoppedHere = stoppable
        noteStop()
    }

    /// The host answered a Stop. One that failed, or that ended no turn, has nothing more to wait for.
    func stopAnswered(failed: Bool) {
        if failed || stoppedHere == "" { stoppedHere = nil }
        noteStop()
    }

    private func noteStop() {
        if isAtWork { wasStoppedHere = stoppedHere == stoppable }
    }

    /// Whether the turn that was going on, or has just ended, was stopped from here.
    private(set) var wasStoppedHere = false

    /// Whether the message at `seq` is among those in memory.
    func covers(_ seq: Int) -> Bool {
        guard loaded, let earliestSeq, let latestSeq else { return false }
        return seq >= earliestSeq && seq <= latestSeq
    }

    public var hasMoreHistory: Bool {
        loaded && rawState.entries.count < total && (earliestSeq ?? 0) > 1
    }

    /// Why the memory could not be organized, until it was read (`dismissCompactionError`).
    public var compactionError: String? {
        guard let failure = state.organizeFailed, failure.at != readFailure else { return nil }
        return failure.message
    }
    private var readFailure: Double?

    /// The host's clock is ahead of this phone's by so much (ms). What came soonest says it best.
    @ObservationIgnored private var clockAhead: Double?

    /// The time on the host, which everything a turn says is told by.
    var serverNow: Double { Date().timeIntervalSince1970 * 1000 + (clockAhead ?? 0) }

    private func heard(at now: Double?) {
        guard let now else { return }
        clockAhead = max(clockAhead ?? -.infinity, now - Date().timeIntervalSince1970 * 1000)
    }

    @ObservationIgnored var rawState: ConversationViewState = .empty
    @ObservationIgnored private var toolResults: [String: ToolResultSummary] = [:]
    @ObservationIgnored private var trailingAssistantEntries: [ProjectedAssistantEntry] = []
    /// The compactions that came by themselves while that turn went on, or before the first reply of the next.
    @ObservationIgnored private var trailingCompactions: [ProjectedCompactionEntry] = []
    @ObservationIgnored private var trailingAssistantItemIndex: Int?
    @ObservationIgnored private var trailingItemId: String?
    @ObservationIgnored private var pendingWords: Task<Void, Never>?
    @ObservationIgnored private var mutationGeneration: UInt64 = 0
    /// Counts snapshots and anchor windows only: the mutations that replace a snapshot still being parsed.
    @ObservationIgnored private var snapshotGeneration: UInt64 = 0

    public init(id: String) {
        self.id = id
    }

    public var tailCursor: SubscribeSince? {
        guard loaded, !anchorHasNewer, let last = rawState.entries.last, last.seq > 0, !last.entryId.isEmpty else {
            return nil
        }
        return SubscribeSince(seq: last.seq, entryId: last.entryId, mediaRev: mediaRev)
    }

    public func reloadForLanguageChange() {
        guard loaded else { return }
        rebuildAllDisplayItems()
    }

    /// Another state of the conversation takes the place of the one there is.
    private func began() {
        mutationGeneration &+= 1
        snapshotGeneration &+= 1
        pendingWords?.cancel()
        pendingWords = nil
        isFromCache = false
    }

    /// What goes on, and all else a snapshot says but for its entries.
    private func take(_ payload: SnapshotPayload) {
        rawState.epoch = payload.epoch
        rawState.mediaRev = payload.mediaRev
        rawState.total = payload.total
        rawState.state = payload.state
        rawState.turn = payload.turn
        rawState.dock = payload.dock
        rawState.unsent = payload.unsent ?? []
        publish()
    }

    /// Everything of `rawState` but its entries, where it is watched.
    private func publish() {
        loaded = rawState.loaded
        epoch = rawState.epoch
        mediaRev = rawState.mediaRev
        total = rawState.total
        state = rawState.state
        unsent = rawState.unsent
        loadingHistory = rawState.loadingHistory
        earliestSeq = rawState.entries.first?.seq
        latestSeq = rawState.entries.last?.seq
        showTurn()
        applyDock(rawState.dock)
    }

    /// The turn as it is by now.
    private func showTurn() {
        pendingWords?.cancel()
        pendingWords = nil
        let next = LiveTurn(wire: rawState.turn)
        guard next != turn else { return }
        turn = next
        if isAtWork {
            if stoppedHere == "new", let id = next?.id { stoppedHere = id }
            noteStop()
        } else if stoppedHere != nil, stoppedHere != "" {
            stoppedHere = nil
        }
    }

    public func applySnapshot(_ payload: SnapshotPayload) {
        setInfo(payload.info)
        heard(at: payload.now)
        began()
        if anchorHasNewer {
            // Preserve the jumped-to historical window until the reader taps "回到最新".
            take(payload)
            snapshotTick &+= 1
            return
        }
        rawState = ConversationReducer.applySnapshot(payload, preserving: rawState)
        rebuildAllDisplayItems()
        scrollTrigger &+= 1
        leavesOlderPart = false
        snapshotTick &+= 1
    }

    /// Applies a server snapshot off `@MainActor` (or incrementally when `payload.delta == true`) so chat opens and
    /// reconnects never block 120 Hz NavigationStack transitions. Returns `false` if a delta `baseSeq` mismatches local tail.
    public func applySnapshotOffMain(_ payload: SnapshotPayload) async -> Bool {
        setInfo(payload.info)
        if anchorHasNewer {
            applySnapshot(payload)
            return true
        }
        if payload.delta == true {
            guard rawState.entries.last?.seq == payload.baseSeq else { return false }
            heard(at: payload.now)
            began()
            rawState.loaded = true
            rawState.loadingHistory = false
            take(payload)
            for entry in payload.entries { store(entry) }
            // The server's count has them already.
            rawState.total = payload.total
            total = payload.total
            refreshTrailingAssistantTurn()
            scrollTrigger &+= 1
            leavesOlderPart = false
            snapshotTick &+= 1
            return true
        }
        heard(at: payload.now)
        // Fast no-op when an identical live tail already sits in memory (e.g., quick tab switch / brief reconnect).
        if loaded, !isFromCache, epoch == payload.epoch, mediaRev == payload.mediaRev,
            latestSeq == payload.entries.last?.seq,
            rawState.entries.count == payload.entries.count, rawState.entries.first?.seq == payload.entries.first?.seq,
            state == payload.state, rawState.turn == payload.turn, rawState.dock == payload.dock,
            unsent == payload.unsent ?? []
        {
            rawState.total = payload.total
            total = payload.total
            leavesOlderPart = false
            snapshotTick &+= 1
            return true
        }
        let nextState = ConversationReducer.applySnapshot(payload, preserving: rawState)
        let entries = nextState.entries
        let live = LiveTurn(wire: nextState.turn)
        mutationGeneration &+= 1
        snapshotGeneration &+= 1
        let gen = mutationGeneration
        let snapshotGen = snapshotGeneration
        let parsed = await Task.detached(priority: .userInitiated) {
            () -> (items: [DisplayItem], toolResults: [String: ToolResultSummary]) in
            var results: [String: ToolResultSummary] = [:]
            for projected in entries {
                if let extracted = MessageParser.extractToolResult(from: projected) {
                    results[extracted.callId] = extracted.summary
                }
            }
            let items = MessageParser.buildDisplayItems(from: entries, precomputedToolResults: results, live: live)
            return (items, results)
        }.value
        guard mutationGeneration == gen else {
            // A history page or cached tail landed meanwhile; this snapshot was built on the older state and is
            // still the newest one, so report it as not applied and let the caller ask for it again.
            return snapshotGeneration != snapshotGen
        }
        // Invalidate any `prependHistoryOffMain` that started while this snapshot was parsing so it merges onto
        // the newly committed entries instead of overwriting them with a stale pre-snapshot slice.
        began()
        rawState = nextState
        publish()
        toolResults = parsed.toolResults
        displayItems = parsed.items
        rebuildTrailingAssistantIndex()
        scrollTrigger &+= 1
        leavesOlderPart = false
        snapshotTick &+= 1
        return true
    }

    /// Monotonic counter bumped on anchor enter/exit so off-main anchor parsing is never aborted by live snapshots.
    @ObservationIgnored private var anchorGeneration: UInt64 = 0

    /// Loads an anchor window returned by `conversations.history.getAround` (for a jump from search).
    public func applyAnchorWindow(_ payload: HistoryAroundResponse) {
        anchorGeneration &+= 1
        enter(payload)
        rebuildAllDisplayItems()
        snapshotTick &+= 1
    }

    /// What goes on goes on as it is: it is not in the older part that is shown.
    private func enter(_ payload: HistoryAroundResponse) {
        began()
        anchorHasNewer = payload.hasNewer
        leavesOlderPart = false
        if let info = payload.info { setInfo(info) }
        rawState = ConversationViewState(
            loaded: true, epoch: payload.epoch, mediaRev: rawState.mediaRev, entries: payload.entries,
            total: payload.total, state: rawState.state, turn: rawState.turn, dock: rawState.dock,
            unsent: rawState.unsent)
    }

    /// Off-main variant of `applyAnchorWindow` so jumping into a heavy session never hitches the UI thread.
    public func applyAnchorWindowOffMain(_ payload: HistoryAroundResponse) async {
        anchorGeneration &+= 1
        let anchorGen = anchorGeneration
        let entries = payload.entries
        let live = turn
        let parsed = await Task.detached(priority: .userInitiated) {
            () -> (items: [DisplayItem], toolResults: [String: ToolResultSummary]) in
            var results: [String: ToolResultSummary] = [:]
            for projected in entries {
                if let extracted = MessageParser.extractToolResult(from: projected) {
                    results[extracted.callId] = extracted.summary
                }
            }
            let items = MessageParser.buildDisplayItems(from: entries, precomputedToolResults: results, live: live)
            return (items, results)
        }.value
        // Given up meanwhile (a message sent).
        guard !Task.isCancelled, anchorGeneration == anchorGen else { return }
        enter(payload)
        publish()
        if turn?.id == live?.id, turn?.steps == live?.steps {
            toolResults = parsed.toolResults
            displayItems = parsed.items
            rebuildTrailingAssistantIndex()
        } else {
            rebuildAllDisplayItems()
        }
        snapshotTick &+= 1
    }

    /// Said by a snapshot, or as it was when it left the list while open.
    func setInfo(_ next: ConversationInfo?) {
        if info != next { info = next }
    }

    public func clearAnchorMode() {
        anchorGeneration &+= 1
        if anchorHasNewer { leavesOlderPart = true }
        anchorHasNewer = false
    }

    public func dismissCompactionError() {
        readFailure = state.organizeFailed?.at
    }

    /// Shows the words written so far now rather than at the next tick (the scroll lab steps a reply token by token).
    func flushWords() {
        guard pendingWords != nil else { return }
        showTurn()
        scrollTrigger &+= 1
    }

    /// Hydrates an unloaded conversation immediately from local SQLite cache off the main thread.
    /// Ignored if a live snapshot already arrived first.
    public func applyCachedSnapshot(_ slice: CachedHistorySlice) async {
        guard !loaded, !slice.entries.isEmpty else { return }
        let gen = mutationGeneration
        let entries = slice.entries
        let parsed = await Task.detached(priority: .userInitiated) {
            () -> (items: [DisplayItem], toolResults: [String: ToolResultSummary]) in
            var results: [String: ToolResultSummary] = [:]
            for projected in entries {
                if let extracted = MessageParser.extractToolResult(from: projected) {
                    results[extracted.callId] = extracted.summary
                }
            }
            let items = MessageParser.buildDisplayItems(from: entries, precomputedToolResults: results)
            return (items, results)
        }.value

        guard !loaded, mutationGeneration == gen else { return }
        mutationGeneration &+= 1
        rawState = ConversationViewState(
            loaded: true,
            epoch: slice.epoch,
            mediaRev: slice.mediaRev,
            entries: entries,
            total: max(slice.total, entries.last?.seq ?? entries.count)
        )
        publish()
        isFromCache = true
        toolResults = parsed.toolResults
        displayItems = parsed.items
        rebuildTrailingAssistantIndex()
        scrollTrigger &+= 1
    }

    /// Takes what was stored of the turn and what changed in it: both show in the same moment. Throws when it does not fit
    /// what is here, and then nothing of it is taken: all of it has to be asked for again.
    public func applyTurn(_ change: TurnChange) throws {
        let next = try ConversationReducer.applyTurn(change, to: rawState, showsOlder: anchorHasNewer)
        heard(at: change.now)
        if change.onlyWrites {
            rawState = next
            guard pendingWords == nil else { return }
            let length = LiveTurn(wire: next.turn)?.parts.reduce(0) { $0 + $1.text.utf8.count } ?? 0
            pendingWords = Task { [weak self] in
                try? await Task.sleep(for: .milliseconds(length > 8_192 ? 80 : 50))
                guard let self, !Task.isCancelled else { return }
                self.flushWords()
            }
            return
        }
        mutationGeneration &+= 1
        let before = turn
        if anchorHasNewer {
            rawState = next
            total = next.total
            return showTurn()
        }
        rawState.turn = next.turn
        showTurn()
        for entry in change.entries ?? [] { store(entry) }
        if before?.stepsWithoutOutput != turn?.stepsWithoutOutput || before?.id != turn?.id
            || !(change.entries ?? []).isEmpty
        {
            refreshTrailingAssistantTurn()
        }
        scrollTrigger &+= 1
    }

    /// Puts an entry after the others, in O(1) instead of reading the whole history again. The turn at the end is put
    /// together by whoever calls this, once (`refreshTrailingAssistantTurn`).
    private func store(_ entry: ProjectedEntry) {
        mutationGeneration &+= 1
        // The host stores an entry, then sends it: a snapshot taken in between has it already, and it is shown once.
        if let index = rawState.entries.lastIndex(where: { $0.seq == entry.seq }) {
            rawState.entries[index] = entry
            return rebuildItems(replacing: entry)
        }
        rawState.entries.append(entry)
        rawState.total += 1
        total = rawState.total
        earliestSeq = rawState.entries.first?.seq
        latestSeq = entry.seq

        switch entry {
        case .hidden:
            break
        case .toolResult:
            if let extracted = MessageParser.extractToolResult(from: entry) {
                toolResults[extracted.callId] = extracted.summary
            }
        case .assistant(let assistantEntry):
            // What woke it for another turn may be nothing that is shown.
            if let last = trailingAssistantEntries.last, last.turn != assistantEntry.turn { endTrailingTurn() }
            if trailingAssistantEntries.isEmpty {
                let row = assistantEntry.turn.map(MessageParser.turnRowId)
                trailingItemId =
                    row.flatMap { row in displayItems.contains { $0.id == row } ? nil : row }
                    ?? assistantEntry.id
            }
            trailingAssistantEntries.append(assistantEntry)
        case .compaction(let compaction) where !compaction.asked:
            trailingCompactions.append(compaction)
        case .compaction, .notice, .trigger, .user:
            // The turn before ends here, also when the entry itself has nothing to show.
            endTrailingTurn()
            if entry.isUser { trailingCompactions.removeAll() }
            if let item = MessageParser.buildSingleNonAssistantItem(from: entry) { displayItems.append(item) }
        }
    }

    private func endTrailingTurn() {
        refreshTrailingAssistantTurn()
        if !trailingAssistantEntries.isEmpty { trailingCompactions.removeAll() }
        trailingAssistantEntries.removeAll(keepingCapacity: true)
        trailingAssistantItemIndex = nil
    }

    /// Replaces an already-loaded entry in place (after background media ingestion emits `entry_updated`)
    /// without appending, incrementing `total`, or forcing a scroll-to-bottom.
    public func applyEntryUpdate(_ entry: ProjectedEntry, mediaRev nextMediaRev: Int) {
        rawState.mediaRev = nextMediaRev
        mediaRev = nextMediaRev
        guard !anchorHasNewer else { return }
        guard rawState.entries.contains(where: { $0.seq == entry.seq }) else { return }
        mutationGeneration &+= 1
        rawState = ConversationReducer.applyEntryUpdate(entry, mediaRev: nextMediaRev, to: rawState)
        rebuildItems(replacing: entry)
    }

    /// The items again, after `entry` took the place of the one with its `seq`.
    private func rebuildItems(replacing entry: ProjectedEntry) {
        if let extracted = MessageParser.extractToolResult(from: entry) {
            toolResults[extracted.callId] = extracted.summary
        }
        displayItems = MessageParser.buildDisplayItems(
            from: rawState.entries, precomputedToolResults: toolResults, live: turn)
        rebuildTrailingAssistantIndex()
    }

    public func applyState(_ next: ConversationState) {
        rawState.state = next
        if state != next { state = next }
    }

    public func applyDock(frame dock: Dock) {
        rawState.dock = dock
        applyDock(dock)
    }

    public func prependHistory(_ entries: [ProjectedEntry]) {
        mutationGeneration &+= 1
        rawState = ConversationReducer.prependHistory(entries, to: rawState)
        rebuildAllDisplayItems()
    }

    /// Parses only the newly prepended history page (plus at most one boundary turn) off the main thread
    /// so upward pagination stays O(pageSize) instead of O(totalLoadedEntries) across deep history.
    public func prependHistoryOffMain(_ entries: [ProjectedEntry]) async {
        let nextState = ConversationReducer.prependHistory(entries, to: rawState)
        let freshCount = nextState.entries.count - rawState.entries.count
        guard freshCount > 0 else {
            rawState.loadingHistory = false
            loadingHistory = false
            return
        }
        let gen = mutationGeneration
        let existingEntries = rawState.entries
        let existingItems = displayItems
        let existingToolResults = toolResults
        let live = turn
        let freshSlice = Array(nextState.entries.prefix(freshCount))

        // What the page before can still change is built again, every later item is kept: up to the end of the first
        // turn, or the person's first message. No compaction is carried past either (`MessageParser.buildDisplayItems`).
        var hasReply = false
        let boundary = existingEntries.prefix { entry in
            switch entry {
            case .compaction(let compaction) where !compaction.asked: return true
            case .hidden, .toolResult: return true
            case .assistant:
                hasReply = true
                return true
            case .compaction, .notice, .trigger: return !hasReply
            case .user: return false
            }
        }

        let parsed = await Task.detached(priority: .userInitiated) {
            () -> (items: [DisplayItem], toolResults: [String: ToolResultSummary]) in
            var results = existingToolResults
            for projected in freshSlice {
                if let extracted = MessageParser.extractToolResult(from: projected) {
                    results[extracted.callId] = extracted.summary
                }
            }
            let rebuilt = MessageParser.buildDisplayItems(
                from: Array(boundary), precomputedToolResults: existingToolResults, live: live)
            let headItems = MessageParser.buildDisplayItems(
                from: freshSlice + boundary, precomputedToolResults: results, live: live)
            return (headItems + existingItems.dropFirst(rebuilt.count), results)
        }.value

        if mutationGeneration == gen {
            mutationGeneration &+= 1
            // Only replace entries + loadingHistory so concurrent live `state`/`turn`/`unsent` updates
            // that arrived during off-main parsing are never overwritten by a stale snapshot.
            rawState.entries = nextState.entries
            rawState.loadingHistory = false
            loaded = rawState.loaded
            total = rawState.total
            loadingHistory = false
            earliestSeq = rawState.entries.first?.seq
            toolResults = parsed.toolResults
            displayItems = parsed.items
            rebuildTrailingAssistantIndex()
        } else if ConversationReducer.historyJoins(entries, earliestSeq: earliestSeq) {
            prependHistory(entries)
        } else {
            setLoadingHistory(false)
        }
    }

    public func setLoadingHistory(_ loading: Bool) {
        rawState.loadingHistory = loading
        loadingHistory = loading
    }

    public func dropUnsent(_ keys: [String]) {
        rawState.unsent.removeAll { keys.contains($0.id) }
        unsent = rawState.unsent
    }

    private func refreshTrailingAssistantTurn() {
        guard !trailingAssistantEntries.isEmpty else { return }
        guard
            let built = MessageParser.buildAssistantTurn(
                id: trailingItemId, from: trailingAssistantEntries, toolResults: toolResults,
                compactions: trailingCompactions,
                steps: turn.flatMap { $0.id != nil && $0.id == trailingAssistantEntries.last?.turn ? $0.steps : nil }
                    ?? [:])
        else {
            return
        }
        if let idx = trailingAssistantItemIndex, idx < displayItems.count {
            if displayItems[idx] != built {
                displayItems[idx] = built
            }
        } else {
            trailingAssistantItemIndex = displayItems.count
            displayItems.append(built)
        }
    }

    private func rebuildAllDisplayItems() {
        publish()
        toolResults.removeAll(keepingCapacity: true)
        for projected in rawState.entries {
            if let extracted = MessageParser.extractToolResult(from: projected) {
                toolResults[extracted.callId] = extracted.summary
            }
        }
        displayItems = MessageParser.buildDisplayItems(
            from: rawState.entries, precomputedToolResults: toolResults, live: turn)
        rebuildTrailingAssistantIndex()
    }

    /// Applies the unified server-authoritative `Dock` snapshot atomically.
    private func applyDock(_ dock: Dock?) {
        queuedMessages = dock?.queue ?? []
        handoff = dock?.handoff ?? []
        pendingNotes = dock?.notes ?? []
        dockNext = dock?.next
        pendingDecisions = dock?.pendingDecision
        pendingSecretRequest = dock?.pendingSecretRequest
        routineSecretNotices = dock?.routineSecretNotices ?? []
        mcpSignInNotices = dock?.mcpSignInNotices ?? []
    }

    /// Rebuilds the trailing assistant index so subsequent incremental `applyEntry` calls stay O(1).
    private func rebuildTrailingAssistantIndex() {
        trailingAssistantEntries.removeAll(keepingCapacity: true)
        trailingCompactions.removeAll()
        // Before its first reply, or past its start, they are its own only when no other turn's reply comes before them.
        var isPastStart = false
        var earlier: [ProjectedCompactionEntry] = []
        scan: for projected in rawState.entries.reversed() {
            switch projected {
            case .hidden, .toolResult:
                continue
            case .compaction(let compaction) where !compaction.asked:
                if isPastStart || !trailingAssistantEntries.isEmpty {
                    earlier.append(compaction)
                } else {
                    trailingCompactions.append(compaction)
                }
            case .compaction, .notice, .trigger, .user:
                isPastStart = true
                trailingCompactions += earlier
                earlier.removeAll()
                if projected.isUser { break scan }
            case .assistant(let a):
                // Those after the turn before are that turn's.
                let isOther = trailingAssistantEntries.last.map { $0.turn != a.turn } ?? false
                if isPastStart || isOther {
                    earlier.removeAll()
                    break scan
                }
                trailingCompactions += earlier
                earlier.removeAll()
                trailingAssistantEntries.append(a)
            }
        }
        trailingCompactions += earlier
        trailingAssistantEntries.reverse()
        trailingCompactions.reverse()
        if !trailingAssistantEntries.isEmpty,
            let last = displayItems.last, case .assistant = last
        {
            trailingAssistantItemIndex = displayItems.count - 1
            trailingItemId = last.id
        } else {
            trailingAssistantItemIndex = nil
            trailingItemId = nil
        }
    }
}
