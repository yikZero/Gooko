import Foundation
import Observation

/// Per-conversation observable view model with O(1) incremental entry projection and adaptive draft coalescing.
@MainActor
@Observable
public final class ConversationViewModel {
    public let id: String
    public private(set) var loaded = false
    public private(set) var epoch: Int?
    public private(set) var mediaRev: Int?
    /// True while showing disk-cached history before a live snapshot arrives on the current connection.
    public private(set) var isFromCache = false
    public private(set) var displayItems: [DisplayItem] = []
    /// Messages sent from this device that the host has not answered for yet: drawn at once, so a send never waits on the
    /// round trip to appear (`outgoing`, `queueing`).
    public internal(set) var sending: [SendingMessage] = []
    public private(set) var draftSegments: [TurnSegment] = []
    public private(set) var state: ConversationState = .idle
    public private(set) var total = 0
    public private(set) var unsent: [QueuedMessage] = []
    public private(set) var compactionError: String?
    public private(set) var loadingHistory = false
    public private(set) var pendingDecisions: PendingDecisionBatch?
    /// What the person has filled in of a question card and not sent (`decisionDraft(for:)`).
    var decisionDraft: DecisionDraft?
    /// The card whose answers are on their way, which can be long while offline: not asked again meanwhile, also when the
    /// chat was left and opened again.
    var answeringCallId: String?
    /// The card that has come up by itself: once, on whichever page of this conversation is on screen.
    var presentedDecisionCallId: String?
    var sends = ChatSends()
    /// Changes to the queued messages, for each page of this conversation.
    let queueEditor = ChatQueueEditor()
    /// Something of the person's that is nowhere else: a message on its way, or the key one whose answer never came has to
    /// go again under, not to be there twice.
    var holdsUnsaved: Bool { sends.hasLost || !sending.isEmpty }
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

    /// Stop ends the turn or a compaction, and drops what waits. A compaction that came by itself after a turn shows only
    /// while something waits on it, and so does Stop.
    var canStop: Bool {
        state.isTurnGoing || !handoff.isEmpty || isCompactingByHand
    }

    /// The person asked for the compaction going on. A long-term conversation's never shows by itself (docs/memory.md).
    var isCompactingByHand: Bool { state.isCompacting && state.compactionReason == "manual" && !isLongTerm }

    /// The turn stopped from here, by its `turnStartedAt` (0: something else that Stop ends).
    private var stoppingTurn: Double?

    /// Stop was pressed here and what it ends has not ended yet, which for a slow one is well after the host's answer.
    var isStopping: Bool { stoppedHere(state) }

    /// Stop was pressed: shown until the turn has ended (`stopAnswered`).
    func beginStopping() {
        stoppingTurn = state.turnStartedAt ?? 0
    }

    /// The host answered a Stop. One that failed, or that ended no turn, has nothing more to wait for.
    func stopAnswered(failed: Bool) {
        if failed || stoppingTurn == 0 { stoppingTurn = nil }
    }

    /// Whether `turn`, as the state said it, was stopped from here.
    func stoppedHere(_ turn: ConversationState) -> Bool {
        stoppingTurn != nil && stoppingTurn == turn.turnStartedAt ?? 0
    }

    /// Whether the message at `seq` is among those in memory.
    func covers(_ seq: Int) -> Bool {
        guard loaded, let earliestSeq, let latestSeq else { return false }
        return seq >= earliestSeq && seq <= latestSeq
    }

    public var hasMoreHistory: Bool {
        loaded && rawState.entries.count < total && (earliestSeq ?? 0) > 1
    }

    /// What was stored last is that the memory was organized.
    var endsInCompaction: Bool {
        for entry in rawState.entries.reversed() {
            switch entry {
            case .hidden: continue
            case .compaction: return true
            default: return false
            }
        }
        return false
    }

    /// When the live turn began (ms since 1970), for its elapsed count, as the server says.
    /// Nothing counts while the turn waits on a card (its person is the one to act), and the time it waited on one is
    /// not the turn's: the count starts that much later.
    public var liveTurnStartedAt: Double? {
        if pendingDecisions?.holdsTurn == true { return nil }
        guard let start = state.turnStartedAt else { return nil }
        let waited = trailingAssistantEntries.reduce(0) { sum, entry in
            entry.parts.reduce(sum) { sum, part in
                guard case .toolCall(let callId, "ask_user", _, _, _) = part, let result = toolResults[callId],
                    !result.answers.isEmpty
                else { return sum }
                return sum + (result.durationMs ?? 0)
            }
        }
        return start + Double(waited)
    }

    @ObservationIgnored var rawState: ConversationViewState = .empty
    @ObservationIgnored private var toolResults: [String: ToolResultSummary] = [:]
    @ObservationIgnored private var trailingAssistantEntries: [ProjectedAssistantEntry] = []
    /// The compactions that came by themselves while that turn went on, or before the first reply of the next.
    @ObservationIgnored private var trailingCompactions: [ProjectedCompactionEntry] = []
    @ObservationIgnored private var trailingAssistantItemIndex: Int?
    @ObservationIgnored private var pendingDraftFlush: Task<Void, Never>?
    @ObservationIgnored private var pendingDraftClearTask: Task<Void, Never>?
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

    public func applySnapshot(_ payload: SnapshotPayload) {
        setInfo(payload.info)
        mutationGeneration &+= 1
        snapshotGeneration &+= 1
        pendingDraftFlush?.cancel()
        pendingDraftFlush = nil
        pendingDraftClearTask?.cancel()
        pendingDraftClearTask = nil
        isFromCache = false
        if anchorHasNewer {
            // Preserve the jumped-to historical window until the reader taps "回到最新".
            rawState.epoch = payload.epoch
            rawState.mediaRev = payload.mediaRev
            rawState.total = payload.total
            rawState.state = payload.state
            rawState.draft = payload.draft
            rawState.unsent = payload.unsent ?? []
            epoch = payload.epoch
            mediaRev = payload.mediaRev
            total = payload.total
            state = payload.state
            unsent = payload.unsent ?? []
            applyDock(payload.draft.dock)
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
            mutationGeneration &+= 1
            snapshotGeneration &+= 1
            pendingDraftFlush?.cancel()
            pendingDraftFlush = nil
            pendingDraftClearTask?.cancel()
            pendingDraftClearTask = nil
            isFromCache = false
            rawState.epoch = payload.epoch
            rawState.mediaRev = payload.mediaRev
            rawState.total = payload.total
            rawState.state = payload.state
            rawState.draft = payload.draft
            rawState.unsent = payload.unsent ?? []
            rawState.loadingHistory = false
            loaded = true
            epoch = payload.epoch
            mediaRev = payload.mediaRev
            total = payload.total
            state = payload.state
            unsent = payload.unsent ?? []
            applyDock(payload.draft.dock)
            loadingHistory = false
            for entry in payload.entries {
                applyEntry(entry)
            }
            // The draft is the run's as it is now, after these entries: a stored reply among them must not empty it.
            rawState.draft = payload.draft
            rawState.total = payload.total
            total = payload.total
            draftSegments = MessageParser.buildDraftSegments(from: payload.draft)
            applyDock(payload.draft.dock)
            leavesOlderPart = false
            snapshotTick &+= 1
            return true
        }
        // Fast no-op when an identical live tail already sits in memory (e.g., quick tab switch / brief reconnect).
        if loaded, !isFromCache, epoch == payload.epoch, mediaRev == payload.mediaRev,
            latestSeq == payload.entries.last?.seq,
            rawState.entries.count == payload.entries.count, rawState.entries.first?.seq == payload.entries.first?.seq,
            state == payload.state, rawState.draft == payload.draft, unsent == payload.unsent ?? []
        {
            rawState.total = payload.total
            total = payload.total
            leavesOlderPart = false
            snapshotTick &+= 1
            return true
        }
        let nextState = ConversationReducer.applySnapshot(payload, preserving: rawState)
        let entries = nextState.entries
        let draft = nextState.draft
        mutationGeneration &+= 1
        snapshotGeneration &+= 1
        let gen = mutationGeneration
        let snapshotGen = snapshotGeneration
        let parsed = await Task.detached(priority: .userInitiated) {
            () -> (
                items: [DisplayItem], toolResults: [String: ToolResultSummary], draftSegs: [TurnSegment]
            ) in
            var results: [String: ToolResultSummary] = [:]
            for projected in entries {
                if let extracted = MessageParser.extractToolResult(from: projected) {
                    results[extracted.callId] = extracted.summary
                }
            }
            let items = MessageParser.buildDisplayItems(from: entries, precomputedToolResults: results)
            let draftSegs = MessageParser.buildDraftSegments(from: draft)
            return (items, results, draftSegs)
        }.value
        guard mutationGeneration == gen else {
            // A history page or cached tail landed meanwhile; this snapshot was built on the older state and is
            // still the newest one, so report it as not applied and let the caller ask for it again.
            return snapshotGeneration != snapshotGen
        }
        // Invalidate any `prependHistoryOffMain` that started while this snapshot was parsing so it merges onto
        // the newly committed entries instead of overwriting them with a stale pre-snapshot slice.
        mutationGeneration &+= 1
        pendingDraftFlush?.cancel()
        pendingDraftFlush = nil
        pendingDraftClearTask?.cancel()
        pendingDraftClearTask = nil
        isFromCache = false
        rawState = nextState
        loaded = nextState.loaded
        epoch = nextState.epoch
        mediaRev = nextState.mediaRev
        total = nextState.total
        state = nextState.state
        unsent = nextState.unsent
        applyDock(nextState.draft.dock)
        loadingHistory = nextState.loadingHistory
        earliestSeq = nextState.entries.first?.seq
        latestSeq = nextState.entries.last?.seq
        toolResults = parsed.toolResults
        displayItems = parsed.items
        draftSegments = parsed.draftSegs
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
        mutationGeneration &+= 1
        snapshotGeneration &+= 1
        pendingDraftFlush?.cancel()
        pendingDraftFlush = nil
        pendingDraftClearTask?.cancel()
        pendingDraftClearTask = nil
        isFromCache = false
        anchorHasNewer = payload.hasNewer
        leavesOlderPart = false
        if let info = payload.info { setInfo(info) }
        let anchorDraft: LiveDraft = payload.hasNewer ? rawState.draft.withoutRun : rawState.draft
        rawState = ConversationViewState(
            loaded: true, epoch: payload.epoch, entries: payload.entries, total: payload.total,
            state: rawState.state, draft: anchorDraft, unsent: rawState.unsent, loadingHistory: false)
        if payload.hasNewer && !draftSegments.isEmpty { draftSegments = [] }
        rebuildAllDisplayItems()
        snapshotTick &+= 1
    }

    /// Off-main variant of `applyAnchorWindow` so jumping into a heavy session never hitches the UI thread.
    public func applyAnchorWindowOffMain(_ payload: HistoryAroundResponse) async {
        anchorGeneration &+= 1
        let anchorGen = anchorGeneration
        let entries = payload.entries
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
        // Given up meanwhile (a message sent).
        guard !Task.isCancelled, anchorGeneration == anchorGen else { return }
        mutationGeneration &+= 1
        snapshotGeneration &+= 1
        pendingDraftFlush?.cancel()
        pendingDraftFlush = nil
        pendingDraftClearTask?.cancel()
        pendingDraftClearTask = nil
        isFromCache = false
        anchorHasNewer = payload.hasNewer
        leavesOlderPart = false
        if let info = payload.info { setInfo(info) }
        let anchorDraft: LiveDraft = payload.hasNewer ? rawState.draft.withoutRun : rawState.draft
        rawState = ConversationViewState(
            loaded: true, epoch: payload.epoch, entries: payload.entries, total: payload.total,
            state: rawState.state, draft: anchorDraft, unsent: rawState.unsent, loadingHistory: false)
        toolResults = parsed.toolResults
        displayItems = parsed.items
        loaded = true
        epoch = payload.epoch
        total = payload.total
        earliestSeq = payload.entries.first?.seq
        latestSeq = payload.entries.last?.seq
        loadingHistory = false
        if payload.hasNewer && !draftSegments.isEmpty { draftSegments = [] }
        rebuildTrailingAssistantIndex()
        applyDock(rawState.draft.dock)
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
        compactionError = nil
    }

    /// Shows the streamed draft now rather than at the next cadence tick (the scroll lab steps a reply token by token).
    func flushPendingDraft() {
        pendingDraftFlush?.cancel()
        pendingDraftFlush = nil
        let nextDraft = MessageParser.buildDraftSegments(from: rawState.draft)
        if nextDraft != draftSegments {
            draftSegments = nextDraft
            scrollTrigger &+= 1
        }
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
            total: max(slice.total, entries.last?.seq ?? entries.count),
            state: .idle,
            draft: .empty,
            unsent: [],
            loadingHistory: false
        )
        loaded = true
        epoch = rawState.epoch
        mediaRev = rawState.mediaRev
        isFromCache = true
        total = rawState.total
        state = .idle
        unsent = []
        loadingHistory = false
        earliestSeq = rawState.entries.first?.seq
        latestSeq = rawState.entries.last?.seq
        toolResults = parsed.toolResults
        displayItems = parsed.items
        draftSegments = []
        applyDock(nil)
        rebuildTrailingAssistantIndex()
        scrollTrigger &+= 1
    }

    /// Incrementally updates `displayItems` in O(1) amortized time instead of re-parsing the full history.
    public func applyEntry(_ entry: ProjectedEntry) {
        if anchorHasNewer {
            rawState.total += 1
            total = rawState.total
            if entry.isAssistant {
                rawState.draft.dropWritten()
            }
            return
        }
        mutationGeneration &+= 1
        // The host stores an entry, then sends it: a snapshot taken in between has it already, and it is shown once.
        let loadedCount = rawState.entries.count
        rawState = ConversationReducer.applyEntry(entry, to: rawState)
        let isShown = rawState.entries.count == loadedCount
        total = rawState.total
        earliestSeq = rawState.entries.first?.seq
        latestSeq = rawState.entries.last?.seq

        switch entry {
        case _ where isShown:
            rebuildItems(replacing: entry)
        case .hidden:
            break
        case .toolResult:
            if let extracted = MessageParser.extractToolResult(from: entry) {
                toolResults[extracted.callId] = extracted.summary
                refreshTrailingAssistantTurn()
            }
        case .assistant(let assistantEntry):
            trailingAssistantEntries.append(assistantEntry)
            refreshTrailingAssistantTurn()
        case .compaction(let compaction) where !compaction.asked:
            trailingCompactions.append(compaction)
            refreshTrailingAssistantTurn()
        case .compaction, .notice, .trigger, .user:
            // The turn before ends here, also when the entry itself has nothing to show.
            if !trailingAssistantEntries.isEmpty || entry.isUser { trailingCompactions.removeAll() }
            trailingAssistantEntries.removeAll(keepingCapacity: true)
            trailingAssistantItemIndex = nil
            if let item = MessageParser.buildSingleNonAssistantItem(from: entry) { displayItems.append(item) }
        }
        if entry.isAssistant {
            pendingDraftFlush?.cancel()
            pendingDraftFlush = nil
            pendingDraftClearTask?.cancel()
            pendingDraftClearTask = nil
            let nextDraft = MessageParser.buildDraftSegments(from: rawState.draft)
            if nextDraft != draftSegments {
                draftSegments = nextDraft
            }
        }

        scrollTrigger &+= 1
    }

    /// Replaces an already-loaded entry in place (after background media ingestion emits `entry_updated`)
    /// without appending, incrementing `total`, clearing `draftSegments`, or forcing a scroll-to-bottom.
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
        displayItems = MessageParser.buildDisplayItems(from: rawState.entries, precomputedToolResults: toolResults)
        rebuildTrailingAssistantIndex()
    }

    public func applyState(_ newState: ConversationState) {
        pendingDraftClearTask?.cancel()
        pendingDraftClearTask = nil

        if !newState.streaming && rawState.draft.hasWritten {
            // Keep what was streamed briefly if `state(streaming: false)` arrives before the final stored assistant
            // entry so `ChatHistoryController` never deletes `live-draft` and snaps back to the preceding user bubble.
            pendingDraftFlush?.cancel()
            pendingDraftFlush = nil
            rawState.state = newState
            rawState.draft.dropTools()
            if state != rawState.state {
                state = rawState.state
            }
            let nextDraft = MessageParser.buildDraftSegments(from: rawState.draft)
            if nextDraft != draftSegments {
                draftSegments = nextDraft
            }
            pendingDraftClearTask = Task { [weak self] in
                try? await Task.sleep(for: .milliseconds(1200))
                guard let self, !Task.isCancelled else { return }
                self.pendingDraftClearTask = nil
                guard !self.rawState.state.streaming, self.rawState.draft.hasWritten else { return }
                self.rawState.draft = self.rawState.draft.withoutRun
                if !self.draftSegments.isEmpty {
                    self.draftSegments = []
                }
            }
        } else {
            rawState = ConversationReducer.applyState(newState, to: rawState)
            if state != rawState.state {
                state = rawState.state
            }
            if !newState.streaming {
                pendingDraftFlush?.cancel()
                pendingDraftFlush = nil
                if !draftSegments.isEmpty {
                    draftSegments = []
                }
            }
        }
    }

    public func applyLiveEvent(_ event: JSONValue) {
        let eventType = event["type"]?.stringValue
        if anchorHasNewer {
            if eventType == "gooko_dock" {
                let changes = ConversationReducer.applyLiveEventInPlace(event, to: &rawState)
                if changes.dockChanged {
                    applyDock(rawState.draft.dock)
                }
            }
            return
        }
        if eventType == "message_start" {
            pendingDraftClearTask?.cancel()
            pendingDraftClearTask = nil
        } else if eventType == "compaction_start" {
            compactionError = nil
        } else if eventType == "compaction_end" {
            let aborted = event["aborted"]?.boolValue == true
            if !aborted, let msg = event["errorMessage"]?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines),
                !msg.isEmpty
            {
                compactionError = msg
            }
        }
        let changes = ConversationReducer.applyLiveEventInPlace(event, to: &rawState)
        if changes.stateChanged {
            state = rawState.state
            if rawState.state.isCompacting {
                scrollTrigger &+= 1
            }
        }
        if changes.dockChanged {
            applyDock(rawState.draft.dock)
        }
        guard changes.draftChanged else { return }
        if pendingDraftFlush == nil {
            let totalChars = rawState.draft.parts.reduce(0) { $0 + $1.text.count }
            let cadenceMs: Int = totalChars > 4_096 ? 80 : 55
            pendingDraftFlush = Task { [weak self] in
                try? await Task.sleep(for: .milliseconds(cadenceMs))
                guard let self, !Task.isCancelled else { return }
                self.flushPendingDraft()
            }
        }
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
                from: Array(boundary), precomputedToolResults: existingToolResults)
            let headItems = MessageParser.buildDisplayItems(
                from: freshSlice + boundary, precomputedToolResults: results)
            return (headItems + existingItems.dropFirst(rebuilt.count), results)
        }.value

        if mutationGeneration == gen {
            mutationGeneration &+= 1
            // Only replace entries + loadingHistory so concurrent live `state`/`draft`/`unsent` updates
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
                from: trailingAssistantEntries, toolResults: toolResults, compactions: trailingCompactions)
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
        loaded = rawState.loaded
        epoch = rawState.epoch
        mediaRev = rawState.mediaRev
        total = rawState.total
        state = rawState.state
        unsent = rawState.unsent
        applyDock(rawState.draft.dock)
        loadingHistory = rawState.loadingHistory
        earliestSeq = rawState.entries.first?.seq
        latestSeq = rawState.entries.last?.seq

        toolResults.removeAll(keepingCapacity: true)
        for projected in rawState.entries {
            if let extracted = MessageParser.extractToolResult(from: projected) {
                toolResults[extracted.callId] = extracted.summary
            }
        }

        displayItems = MessageParser.buildDisplayItems(from: rawState.entries, precomputedToolResults: toolResults)
        draftSegments = MessageParser.buildDraftSegments(from: rawState.draft)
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
        // Past the start of the turn, compactions with no reply before them are still its own.
        var isPastStart = false
        var earlier: [ProjectedCompactionEntry] = []
        scan: for projected in rawState.entries.reversed() {
            switch projected {
            case .hidden, .toolResult:
                continue
            case .compaction(let compaction) where !compaction.asked:
                if isPastStart { earlier.append(compaction) } else { trailingCompactions.append(compaction) }
            case .compaction, .notice, .trigger, .user:
                isPastStart = true
                trailingCompactions += earlier
                earlier.removeAll()
                if projected.isUser { break scan }
            case .assistant(let a):
                // Those after the turn before are that turn's.
                if isPastStart {
                    earlier.removeAll()
                    break scan
                }
                trailingAssistantEntries.append(a)
            }
        }
        trailingCompactions += earlier
        trailingAssistantEntries.reverse()
        trailingCompactions.reverse()
        if !trailingAssistantEntries.isEmpty,
            case .assistant = displayItems.last
        {
            trailingAssistantItemIndex = displayItems.count - 1
        } else {
            trailingAssistantItemIndex = nil
        }
    }
}
