import Foundation

// What a turn did, as it is drawn: each thing the agent said, with one line under it for the steps that came of it. As the
// desktop's `turnWork.ts`; `ChatRowLayout+Turn.swift` draws it.

/// One thing said and the steps that came after it. Steps before anything was said have a group without words.
struct WorkGroup: Sendable, Equatable {
    /// What it goes by, from its first letter or step on.
    let key: String
    /// How many segments come before it.
    let at: Int
    var words: String?
    var steps: [ProcessStep] = []

    /// The turn's segments by what was said. `cards`: before which segments an answered card stands; what follows one is
    /// a group of its own.
    static func of(_ segments: [TurnSegment], cards: [Int] = []) -> [WorkGroup] {
        var groups: [WorkGroup] = []
        for (at, segment) in segments.enumerated() {
            switch segment {
            case .text(let id, let markdown):
                groups.append(WorkGroup(key: id, at: at, words: markdown))
            case .process(_, let steps):
                if let last = groups.last, !cards.contains(at) {
                    groups[groups.count - 1].steps = last.steps + steps
                } else {
                    // By where it stands: a thought that comes first goes to the step it leads to.
                    groups.append(WorkGroup(key: "after:\(groups.last?.key ?? "")", at: at, steps: steps))
                }
            }
        }
        for index in groups.indices {
            let isEnd = index == groups.count - 1
            let steps = groups[index].steps
            guard steps.contains(where: \.isPreparation) else { continue }
            groups[index].steps = steps.enumerated()
                .filter { !$1.isPreparation || (isEnd && $0 == steps.count - 1) }.map(\.element)
        }
        return groups
    }

    /// What of it stands while all of the turn does. A thought that no step has come of says nothing by itself, and would
    /// go once one does; the last one is what the turn is at, or where it ended.
    func standingSteps(isLast: Bool) -> [ProcessStep] {
        isLast || steps.contains { !$0.isThinking } ? steps : []
    }

    /// Without the thoughts at its end: a step may still come of them, and until then the line of what the turn is at has
    /// them.
    var withoutOpenThought: WorkGroup {
        var group = self
        while group.steps.last?.isThinking == true { group.steps.removeLast() }
        return group
    }

    /// What came after the answer without being work of the turn's goes before it: nothing stands under the last words.
    static func answerLast(_ groups: [WorkGroup], _ answer: String) -> [WorkGroup] {
        guard let last = groups.last, last.key == answer, !last.steps.isEmpty else { return groups }
        var words = last
        words.steps = []
        return groups.dropLast() + [WorkGroup(key: "after:\(last.key)", at: last.at, steps: last.steps), words]
    }
}

extension ProcessStep {
    /// Preparation that worked (a tool looked up) is no step to tell of once something follows it.
    fileprivate var isPreparation: Bool {
        guard case .tool(_, _, _, false, _, false, let detail?) = self else { return false }
        return detail.label.minor && !detail.interrupted && detail.thoughts.isEmpty
    }
}

/// What stands of a turn that is over while its head is closed. Which words are its answer, the server says (`TurnReply`).
///
/// A turn can be over without one: it gave way to its person's next message, or ended on a card for them. The last thing it
/// said then stays out, as nothing else tells what it was doing. Not of one that was `stopped`: that is said on the head.
struct FoldedTurn: Sendable, Equatable {
    /// It did something that goes into its head. Words alone have none.
    var hasWork = false
    /// The group whose words stand under the head: the answer, else the last thing it said.
    var kept: String?
    /// They are its answer.
    var answered = false

    init(hasWork: Bool = false, kept: String? = nil, answered: Bool = false) {
        self.hasWork = hasWork
        self.kept = kept
        self.answered = answered
    }

    init(_ groups: [WorkGroup], reply: TurnReply?, stopped: Bool) {
        // That its memory was organized is no work of the turn's.
        hasWork = groups.contains { $0.steps.contains { !$0.isOrganized } }
        let isAnswer = reply?.done == true
        if let reply, isAnswer || !stopped { kept = groups.first { $0.key == reply.from }?.key }
        answered = isAnswer && kept != nil
    }
}

/// What the line of the last group says while the turn goes on.
enum NowLine: Sendable, Equatable {
    /// `others`: how many more run at the same time.
    case step(id: String, others: Int)
    /// A step that is being written. Which one is not known from its first letter on.
    case writing(ToolStepLabel?)
    /// `part`: the thought, when it lets one be read.
    case thinking(part: String?)
    case organizing(overflow: Bool)
    case retrying(attempt: Int, of: Int)

    /// Doing something else for less than this, the line still says the step before: most of it is over sooner.
    static let saysAfterMs: Double = 500

    /// What the turn is at, in the one line there is for it. None where the head says it (it waits for its person), or the
    /// words themselves. `changesIn`: after how long (ms) it is another, with nothing new from the server.
    static func of(_ live: LiveTurn, _ group: WorkGroup?, at: Double) -> (line: NowLine?, changesIn: Double?) {
        let tools = (group?.steps ?? []).filter(\.isTool)
        let waits = saysAfterMs - (at - live.since)
        func soon(_ line: NowLine) -> (NowLine?, Double?) {
            guard let before = tools.last, waits > 0 else { return (line, nil) }
            return (.step(id: before.id, others: 0), waits)
        }
        switch live.now {
        case .thinking(let part): return soon(.thinking(part: part))
        case .writing(_, _, let step?): return (.writing(step), nil)
        case .writing: return soon(.writing(nil))
        case .working(let calls):
            // Calls of one message may have to wait for each other.
            let running = calls.filter { live.steps[$0]?.state == .runs }
            let shown = running.isEmpty ? Array(calls.prefix(1)) : running
            guard let step = tools.last(where: { shown.contains($0.id) }) else { return (nil, nil) }
            return (.step(id: step.id, others: shown.count - 1), nil)
        case .organizing(let reason): return (.organizing(overflow: reason == "overflow"), nil)
        case .retrying(let attempt, let of): return (.retrying(attempt: attempt, of: of), nil)
        case .starting, .saying, .asking, .stopping, .closing: return (nil, nil)
        }
    }
}

extension LiveTurn {
    /// The turns before the one at work that are of the same run, back to the last that has its answer: their person wrote
    /// while it was at work, and all of it stays to be seen until the run is over.
    func turnsGoingOn(in items: [DisplayItem]) -> Set<String> {
        var going: Set<String> = []
        guard let after else { return going }
        for item in items.reversed() {
            guard case .assistant(let rowId, _, _, _, _, _, _, _, _, let facts) = item else { continue }
            if id != nil, facts.turn == id { continue }
            if facts.lastSeq <= after || facts.reply?.done == true { break }
            going.insert(rowId)
        }
        return going
    }

    /// Until a message of its person's ends the answer that is being written (src/agent/giving-way.ts): not while it runs
    /// or waits for anything.
    var canGiveWay: Bool {
        switch now {
        case .organizing, .retrying, .starting(queued: true): false
        default: steps.isEmpty
        }
    }

    /// What comes below the message it gives way to: a turn of its own, that begins to count with it. What is thought now
    /// goes on there as what is thought about the message.
    func next(at now: Double) -> LiveTurn {
        LiveTurn(clock: .stands(ms: 0), now: isThinking ? .thinking(part: nil) : .starting(queued: false), since: since)
    }

    private var isThinking: Bool { if case .thinking = now { true } else { false } }

    /// As it is drawn from the moment it gives way: up to its last words, with the thought before them.
    var givingWay: LiveTurn {
        var turn = self
        let end = parts.lastIndex { !$0.isThinking }.map { $0 + 1 } ?? 0
        turn.parts = Array(parts.prefix(end))
        return turn
    }
}
