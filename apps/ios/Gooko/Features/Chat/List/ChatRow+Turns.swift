import Foundation

// The list's rows, put together from the conversation's items and the turn that goes on (docs/design-system-ios.md §1).
// What the turn is at, the server says (`LiveTurn`).

/// What the turn that goes on is at, as its row shows it.
struct TurnAtWork: Equatable, Sendable {
    let clock: LiveTurn.Clock
    /// It waits for its person's answer: its head says so, and it does nothing.
    var isAsking = false
    /// What the line of its last group says.
    var line: NowLine? = nil
    /// When that is another with nothing new from the server (ms since 1970, the server's).
    var changesAt: Double? = nil

    init(_ live: LiveTurn, last group: WorkGroup?, at: Double) {
        clock = live.clock
        if case .asking = live.now { isAsking = true }
        let now = NowLine.of(live, group, at: at)
        line = now.line
        changesAt = now.changesIn == nil ? nil : live.since + NowLine.saysAfterMs
    }

    /// For how many whole seconds it has been at it.
    func seconds(at now: Double) -> Int {
        switch clock {
        case .since(let since): max(0, Int((now - since) / 1000))
        case .stands(let ms): ms / 1000
        }
    }

    /// When it shows something else by itself.
    func nextChange(after now: Double) -> Double? {
        let tick: Double? =
            if case .since(let since) = clock { since + Double(max(0, Int((now - since) / 1000)) + 1) * 1000 } else {
                nil
            }
        return [tick, changesAt].compactMap { $0 }.filter { $0 > now }.min()
    }
}

/// Which turns have folded into their heads. It is the one thing in a conversation that gets shorter by itself, so it does
/// while its reader follows the bottom, where the answer stays as the rest goes. Who scrolled up to read keeps all of it
/// until they are back at the bottom, or leave.
struct TurnFolds {
    /// The rows that show all they did.
    private var standing: Set<String> = []

    /// `isDue`: it is over, and nothing keeps it open. First seen so, it is folded from the start.
    func folds(_ row: String, isDue: Bool, follows: Bool) -> Bool {
        isDue && (follows || !standing.contains(row))
    }

    /// These rows are on screen. Not before: until then their reader may still take hold of what would fold.
    mutating func shown(_ rows: [ChatRow]) {
        for row in rows {
            guard case .assistant(_, _, _, _, _, _, let isFolded, _) = row.kind else { continue }
            if isFolded { standing.remove(row.id) } else { standing.insert(row.id) }
        }
    }
}

extension ChatRow {
    /// What a turn said and did, in the groups its row draws.
    var groups: [WorkGroup] {
        guard case .assistant(let segments, _, _, _, _, _, let isFolded, _) = kind else { return [] }
        let groups = WorkGroup.of(segments, cards: cards.map(\.at))
        guard isFolded, let kept = fold?.kept else { return groups }
        return WorkGroup.answerLast(groups, kept)
    }

    /// The row of a turn that has nothing stored yet and no name: it begins below what its person wrote.
    static let nextId = "live-next"

    /// `live`: the turn that goes on. `now`: the time on the server.
    /// `folds`: whether a turn is in its head, if it `isDue` (`TurnFolds`).
    static func rows(
        items: [DisplayItem],
        live: LiveTurn? = nil,
        now: Double = 0,
        /// The memory organized before the turn said or did anything.
        organized: [ProcessStep] = [],
        /// The memory is being organized outside of a turn: because it is full (`overflow`), or as its person asked.
        organizing: (shows: Bool, overflow: Bool) = (false, false),
        folds: (_ row: String, _ isDue: Bool) -> Bool = { $1 },
        atLatest: Bool = true,
        pendingNotes: [PendingNoteSummary] = [],
        assistantName: String? = "Gooko",
        sending: [SendingMessage] = [],
        /// Messages the turn going on has not read.
        steers: [SendingMessage] = [],
        /// The row each turn was drawn in (`joinWordlessTurns`).
        places: [String: String] = [:],
        next: DockNext? = nil,
        /// A reply of `next` was tapped: its buttons go, and the to-do line does not come back in their place.
        replySent: Bool = false
    ) -> [ChatRow] {
        let steers = atLatest ? steers : []
        let (stored, joined) = joinWordlessTurns(items, places: places)
        var items = stored
        // Drawn so from the moment they send it: the thought it breaks off is gone and what comes next is announced below
        // the message, where both will be a moment later.
        let givesWay =
            live.map { $0.canGiveWay && steers.prefix { !$0.isCompaction }.contains(where: \.ownWords) } ?? false
        let live = givesWay ? live?.givingWay : live
        let going = live?.turnsGoingOn(in: items) ?? []
        var liveRow: String?
        var isWaitingForRoom = false
        if let live {
            isWaitingForRoom = live.now == .starting(queued: true)
            if let turn = live.id {
                liveRow =
                    items.last {
                        if case .assistant(_, _, _, _, _, _, _, _, _, let facts) = $0 {
                            facts.turn == turn
                        } else {
                            false
                        }
                    }?.id
                if liveRow == nil, !isWaitingForRoom, !(givesWay && live.parts.isEmpty) {
                    let row = MessageParser.turnRowId(turn)
                    liveRow = row
                    items.append(
                        .assistant(
                            id: row, segments: organized.isEmpty ? [] : TurnSegments.of(organized), toolImages: [],
                            files: [:], facts: TurnFacts(turn: turn)))
                }
            }
        }
        if atLatest { items += sending.map(\.item) }
        items += steers.map(\.item)
        let begins = live.map { givesWay || ($0.id == nil && !isWaitingForRoom) } ?? false
        if begins { items.append(.assistant(id: nextId, segments: [], toolImages: [], files: [:])) }

        let linked = Self.linkDecisionAnswers(items)
        let triggerLinks = Self.linkSystemTriggers(items)
        // The owner's to-do shows under the newest turn only: the last item that is not a notice, when nothing newer is
        // beyond this window and nothing runs.
        let latest =
            atLatest && live == nil
            ? items.lastIndex {
                switch $0 {
                case .notice, .compaction, .trigger, .runResultCards: false
                default: true
                }
            } : nil
        var rows: [ChatRow] = []
        var previous: DisplayItem?
        var wasAnswered = false
        for (index, item) in items.enumerated() {
            if linked.absorbedUserIndices.contains(index) || triggerLinks.absorbedIndices.contains(index) { continue }
            // What an answered card led to belongs to it.
            let gap =
                previous.map { wasAnswered && item.isAssistant ? 16 : gapAbove(item, previous: $0) } ?? 0
            switch item {
            case .user:
                if let row = userRow(item, gapAbove: gap) { rows.append(row) }
            case .assistant(
                let id, let segments, let toolImages, let stop, let files, let durationMs, let todo, let timestampMs,
                let asks, let facts):
                let isLiveRow = id == liveRow || id == nextId
                let answers = linked.answersByAssistantIndex[index] ?? []
                let triggers = triggerLinks.triggersByAssistantIndex[index] ?? []
                if !isLiveRow, answers.isEmpty, Self.isHiddenPendingAskTurn(item) { continue }
                let turn = id == nextId && givesWay ? live.map { $0.next(at: now) } : isLiveRow ? live : nil
                let cards = asks.cards
                let all =
                    turn.map { TurnSegments.adding($0.parts, to: segments, cardAt: facts.cardAt) } ?? segments
                // At the end of a part of the conversation what follows is not here: nothing was broken off there.
                let isCut = facts.isCut && turn == nil && (atLatest || index < items.count - 1)
                let isBroken = turn == nil && (stop != nil || isCut)
                // Where the latest one broke off is what its person goes on from: it folds once they do.
                let isDue = turn == nil && !going.contains(id) && !(isBroken && index == latest)
                let isFolded = folds(id, isDue)
                let groups = WorkGroup.of(all, cards: cards.map(\.at))
                let works = turn != nil && !(givesWay && id != nextId)
                let took = turn.flatMap { works ? nil : $0.clock.ms(at: now) }
                rows.append(
                    ChatRow(
                        id: id,
                        kind: .assistant(
                            segments: all, toolImages: toolImages, stop: stop, files: files,
                            streaming: turn?.parts.isEmpty == false,
                            durationMs: works ? nil : durationMs ?? took, folded: isFolded, triggers: triggers),
                        gapAbove: gap,
                        timestampMs: timestampMs,
                        // Replies stand in for the to-do line, also once one was tapped and the turn moves on.
                        ownerTodo: index == latest && next == nil ? todo : nil,
                        quickReplies: index == latest && !replySent ? next : nil,
                        decisionAnswers: answers,
                        absorbedIds: (linked.absorbedIdsByAssistantIndex[index] ?? []) + triggers.map(\.id)
                            + (joined[id] ?? []),
                        isLatestTurn: index == latest,
                        isLive: turn != nil,
                        work: works ? turn.map { TurnAtWork($0, last: groups.last, at: now) } : nil,
                        fold: turn == nil ? FoldedTurn(groups, reply: facts.reply, stopped: isBroken) : nil,
                        isCut: isCut,
                        cards: cards
                    ))
            case .notice(let id, let title, let preview, let body, let time, let count):
                rows.append(
                    ChatRow(
                        id: id, kind: .notice(title: title, preview: preview, body: body, time: time, count: count),
                        gapAbove: gap))
            case .trigger(let id, let trigger):
                rows.append(ChatRow(id: id, kind: .trigger(trigger), gapAbove: gap))
            case .runResultCards(let id, let cards, let closed, let rest, let time):
                rows.append(
                    ChatRow(
                        id: id, kind: .runResultCards(cards: cards, closed: closed, rest: rest, time: time),
                        gapAbove: gap))
            case .compaction(let id, let summary, let time):
                rows.append(ChatRow(id: id, kind: .compaction(summary: summary, time: time), gapAbove: gap))
            case .routineResult(let id, let title, let body):
                rows.append(ChatRow(id: id, kind: .routineResult(title: title, body: body), gapAbove: gap))
            }
            previous = item
            wasAnswered = linked.answersByAssistantIndex[index] != nil
        }
        if organizing.shows, atLatest, live == nil {
            // In the place of the line that says so once it is done, from the start.
            let line = DisplayItem.compaction(id: "live-compacting", summary: "", time: nil)
            rows.append(
                ChatRow(
                    id: "live-compacting",
                    kind: .organizing(
                        label: L10n.t(organizing.overflow ? "chat.row.compactingOverflow" : "chat.row.compacting")),
                    gapAbove: previous.map { gapAbove(line, previous: $0) } ?? 0))
        }
        if atLatest, let notes = PendingNotesRow.row(pendingNotes, assistantName: assistantName) { rows.append(notes) }
        return rows
    }

    /// A message not stored yet, or the line of what comes after it.
    var isAtTail: Bool { id.hasPrefix("sending-") || id == Self.nextId }

    /// A message to the agent.
    static func userRow(_ item: DisplayItem, gapAbove: CGFloat) -> ChatRow? {
        guard
            case .user(let id, let text, let files, let answers, let sender, let timestampMs, let quote, let said) =
                item
        else { return nil }
        return ChatRow(
            id: id, kind: .user(text: text, files: files, answers: answers, sender: sender, quote: quote),
            gapAbove: gapAbove, timestampMs: timestampMs, said: said ?? [])
    }
}

extension DisplayItem {
    fileprivate var isAssistant: Bool { if case .assistant = self { true } else { false } }
}

extension TurnSegments {
    static func of(_ steps: [ProcessStep]) -> [TurnSegment] {
        var run = TurnSegments()
        for step in steps { run.step(step) }
        return run.all
    }
}

extension LiveTurn.Clock {
    /// Nil before it has begun to count.
    fileprivate func ms(at now: Double) -> Int? {
        switch self {
        case .since(let since): now > since ? Int(now - since) : nil
        case .stands(let ms): ms
        }
    }
}
