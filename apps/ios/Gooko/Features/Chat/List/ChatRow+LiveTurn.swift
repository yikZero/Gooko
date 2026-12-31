import Foundation

// The turn still running: how its stored part and the live draft share one timeline (Desktop `AssistantTurnItem`).

extension ChatRow {
    /// Which part of a turn at work a row is, where its own segments do not tell.
    enum LivePart: Equatable, Sendable {
        /// It has the turn's head, and what is written now is the row below.
        case goesOnBelow
        /// It has the turn's head, which says that the turn waits on its person.
        case waits
        /// The turn's head is in the row above.
        case underHead
    }

    /// What the turn whose head it is does now.
    enum HeadWork { case none, works, waits }

    /// A stored turn's segments as they are drawn: as `live` has them, else folded; one that stays `open` keeps what it
    /// showed at work.
    static func shown(
        _ segments: [TurnSegment], stop: EntryStop?, live: [TurnSegment]?, open: Bool
    ) -> (segments: [TurnSegment], folded: Bool, endsInSteps: Bool) {
        if let live { return (live, false, false) }
        if open {
            let fold = MessageParser.LiveFold.due(segments, writes: false)
            return (MessageParser.liveView(stored: segments, draft: [], fold: fold).stored, false, false)
        }
        let isCut = MessageParser.isCut(segments: segments, stop: stop, streaming: false)
        return MessageParser.foldFinishedSegments(segments, stopped: stop != nil || isCut)
    }

    /// The draft without the calls that ask its person something.
    static func withoutAsking(_ draft: [TurnSegment]) -> [TurnSegment] {
        draft.compactMap { segment in
            guard case .process(let id, let steps) = segment else { return segment }
            let rest = steps.filter { if case .tool(_, "ask_user", _, _, _, _, _) = $0 { false } else { true } }
            return rest.isEmpty ? nil : .process(id: id, steps: rest)
        }
    }

    /// The turn still running, as Desktop draws it. A stored tool call without a result is running, not cut; the draft's
    /// run of it (`draft-tool-<callId>`, with its output line) takes the stored call's place instead of a row of its own,
    /// under the thought the stored call followed. A call whose result is stored is over, whatever the draft still says.
    /// The draft's first block of steps continues the stored turn's last one, so the timeline keeps every step and stays
    /// open between rounds instead of folding each time a thought or a tool starts. The rest of the draft stays the draft.
    static func liveTurn(_ segments: [TurnSegment], draft: [TurnSegment]) -> (
        stored: [TurnSegment], draft: [TurnSegment]
    ) {
        let draftPrefix = "draft-tool-"
        // The draft's run of each call, under the stored call's id (an opened row stays open once the call ends).
        var runs: [String: ProcessStep] = [:]
        for case .process(_, let steps) in draft {
            for case .tool(let id, let name, let summary, let isError, let output, true, let detail) in steps
            where id.hasPrefix(draftPrefix) {
                let callId = String(id.dropFirst(draftPrefix.count))
                runs[callId] = .tool(
                    id: callId, name: name, summary: summary, isError: isError, output: output, isRunning: true,
                    detail: detail)
            }
        }
        var storedCalls = Set<String>()
        var stored: [TurnSegment] = segments.map { segment in
            guard case .process(let id, let steps) = segment else { return segment }
            return .process(
                id: id,
                steps: steps.map { step in
                    guard case .tool(let callId, let name, let summary, let isError, let output, _, let detail) = step
                    else { return step }
                    storedCalls.insert(callId)
                    // The result can be stored before the word that the tool ended: the stored step says more.
                    guard let detail, detail.unanswered else { return step }
                    if case .tool(_, let runName, let runSummary, let runError, let runOutput, _, let run?)? = runs[
                        callId]
                    {
                        return .tool(
                            id: callId, name: runName, summary: runSummary, isError: runError, output: runOutput,
                            isRunning: true,
                            detail: ToolStepDetail(
                                label: run.label, input: run.input, given: run.given, tail: run.tail,
                                thought: detail.thought,
                                thoughtMs: detail.thoughtMs))
                    }
                    let running = ToolStepDetail(
                        label: detail.label, input: detail.input, given: detail.given, tail: detail.tail,
                        durationMs: detail.durationMs, thought: detail.thought, thoughtMs: detail.thoughtMs)
                    return .tool(
                        id: callId, name: name, summary: summary, isError: isError, output: output, isRunning: true,
                        detail: running)
                })
        }
        // The draft's runs of stored calls are drawn in the stored turn; a block left without steps goes.
        var rest: [TurnSegment] = draft.compactMap { segment in
            guard case .process(let id, let steps) = segment else { return segment }
            let kept = steps.filter { step in
                guard case .tool(let id, _, _, _, _, _, _) = step, id.hasPrefix(draftPrefix) else { return true }
                return !storedCalls.contains(String(id.dropFirst(draftPrefix.count)))
            }
            return kept.isEmpty ? nil : .process(id: id, steps: kept)
        }
        if case .process(let lastId, let lastSteps) = stored.last, case .process(_, let next) = rest.first {
            stored[stored.count - 1] = .process(id: lastId, steps: lastSteps + next)
            rest.removeFirst()
        }
        return (stored, rest)
    }
}

/// Up to where the turn at work has folded, as its reader sees it: it goes on only while they follow the latest, so nothing
/// they scrolled up to read folds under them. A value of the list's controller.
struct LiveTurnFold {
    private var turn: String?
    private var fold: MessageParser.LiveFold?

    /// `turn`: the message the turn answers, or whatever comes before it.
    mutating func next(_ segments: [TurnSegment], writes: Bool, turn: String?, follows: Bool) -> MessageParser.LiveFold?
    {
        if follows || turn != self.turn {
            self.turn = turn
            fold = .due(segments, writes: writes)
        }
        return fold
    }
}
