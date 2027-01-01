import Foundation
import UIKit

@testable import Gooko

// What a server tells of a turn, written by hand for a test. The recorded turns are in test/fixtures/turn-scenes.json.

extension LiveTurn {
    /// A turn at work. `runs`: its calls that run now, `waits`: those that wait for one of them.
    static func at(
        _ now: Now = .starting(queued: false), id: String? = "t", clock: Clock = .stands(ms: 5000), since: Double = 0,
        writes: [Part] = [], runs: [String] = [], waits: [String] = [], tail: String? = nil, after: Int? = nil
    ) -> LiveTurn {
        let steps =
            runs.map { ($0, Step(state: .runs, startedAt: since, tail: tail, waitsForRoom: false)) }
            + waits.map { ($0, Step(state: .waits, startedAt: nil, tail: nil, waitsForRoom: false)) }
        return LiveTurn(
            id: id, after: after, clock: clock, now: now, since: since, parts: writes,
            steps: Dictionary(uniqueKeysWithValues: steps))
    }

    static func working(_ runs: String..., id: String? = "t") -> LiveTurn {
        at(.working(calls: runs), id: id, runs: runs)
    }

    static func saying(_ text: String, part: String = "p", id: String? = "t") -> LiveTurn {
        at(.saying(part: part), id: id, writes: [.said(text, part)])
    }

    /// As its server sends it.
    var wire: JSONValue {
        let clock: [String: JSONValue] =
            switch clock {
            case .since(let since): ["since": .number(since)]
            case .stands(let ms): ["ms": .number(Double(ms))]
            }
        var fields: [String: JSONValue] = [
            "now": now.wire(since: since),
            "clock": .object(clock),
            "steps": .object(
                steps.mapValues { step in
                    var fields: [String: JSONValue] = ["is": .string(step.state.rawValue)]
                    fields["startedAt"] = step.startedAt.map { .number($0) }
                    fields["tail"] = step.tail.map { .string($0) }
                    if step.waitsForRoom { fields["waitsForRoom"] = .bool(true) }
                    return .object(fields)
                }),
        ]
        fields["id"] = id.map { .string($0) }
        fields["after"] = after.map { .number(Double($0)) }
        if !parts.isEmpty {
            fields["answer"] = .object([
                "at": .number(since),
                "parts": .array(
                    parts.map {
                        .object([
                            "id": .string($0.id), "type": .string($0.isThinking ? "thinking" : "text"),
                            "text": .string($0.text),
                        ])
                    }),
            ])
        }
        return .object(fields)
    }
}

extension LiveTurn.Now {
    fileprivate func wire(since: Double) -> JSONValue {
        let fields: [String: JSONValue] =
            switch self {
            case .starting(let queued): ["is": "starting"] + (queued ? ["queued": .bool(true)] : [:])
            case .thinking(let part): ["is": "thinking"] + (part.map { ["part": .string($0)] } ?? [:])
            case .saying(let part): ["is": "saying", "part": .string(part)]
            case .writing(let callId, let name, _):
                ["is": "writing", "callId": .string(callId), "name": .string(name)]
            case .working(let calls): ["is": "working", "calls": .array(calls.map { .string($0) })]
            case .asking(let callId): ["is": "asking", "callId": .string(callId)]
            case .organizing(let reason): ["is": "organizing", "reason": .string(reason)]
            case .retrying(let attempt, let of):
                ["is": "retrying", "attempt": .number(Double(attempt)), "of": .number(Double(of))]
            case .stopping: ["is": "stopping"]
            case .closing(let answered): ["is": "closing"] + (answered ? ["answered": .bool(true)] : [:])
            }
        return .object(fields + ["since": .number(since)])
    }
}

extension LiveTurn.Part {
    static func said(_ text: String, _ id: String = "p") -> LiveTurn.Part {
        .init(id: id, isThinking: false, text: text)
    }
    static func thought(_ text: String, _ id: String = "th") -> LiveTurn.Part {
        .init(id: id, isThinking: true, text: text)
    }
}

extension JSONValue: @retroactive ExpressibleByStringLiteral {
    public init(stringLiteral value: String) { self = .string(value) }
}

extension [String: JSONValue] {
    fileprivate static func + (one: Self, other: Self) -> Self { one.merging(other) { $1 } }
}

extension ConversationViewModel {
    /// One frame: `entries` are stored and the turn is now `turn`, in the same moment.
    func tell(_ turn: LiveTurn?, _ entries: [ProjectedEntry] = []) {
        try! applyTurn(
            TurnChange(
                now: Date().timeIntervalSince1970 * 1000, entries: entries,
                ops: [.array(["r", turn?.wire ?? .null])]))
    }

    /// More entries, and the turn as it was.
    func tell(_ entries: ProjectedEntry...) {
        try! applyTurn(TurnChange(now: Date().timeIntervalSince1970 * 1000, entries: entries))
    }

    /// The last thing being written goes on.
    func write(_ more: String) {
        let at = Double(turn!.parts.count - 1)
        try! applyTurn(
            TurnChange(
                now: Date().timeIntervalSince1970 * 1000,
                ops: [.array(["a", .array(["answer", "parts", .number(at), "text"]), .string(more)])]))
    }
}

extension Dock {
    /// As its server sends it.
    static func read(_ raw: String) throws -> Dock { try JSONDecoder().decode(Dock.self, from: Data(raw.utf8)) }
}

extension JSONValue {
    func decoded<T: Decodable>(as type: T.Type) throws -> T {
        try JSONDecoder().decode(type, from: JSONEncoder().encode(self))
    }
}

extension ChatRow {
    /// A turn's row as the list makes it. Over, with words at its end, those are its answer.
    static func turn(
        _ segments: [TurnSegment], live: LiveTurn? = nil, now: Double = 1000, stop: EntryStop? = nil,
        isCut: Bool = false, ms: Int? = nil, images: [AssistantToolImage] = [], triggers: [SystemTriggerItem] = [],
        cards: [AnsweredCard] = [], files: [String: FileObject] = [:], follows: Bool = true, isLatest: Bool = true
    ) -> ChatRow {
        let words = segments.compactMap { if case .text(let id, _) = $0 { id } else { nil } }.last
        let isAnswered = live == nil && stop == nil && !isCut && words != nil && words == segments.last?.id
        let item = DisplayItem.assistant(
            id: "a", segments: segments, toolImages: images, stop: stop, files: files, durationMs: ms,
            asks: TurnAsks(asked: !cards.isEmpty, cards: cards),
            facts: TurnFacts(
                turn: "t", reply: words.map { TurnReply(from: $0, done: isAnswered) }, lastSeq: 2, isCut: isCut,
                cardAt: cards.last?.at))
        let later: [DisplayItem] = isLatest ? [] : [.user(id: "u2", text: "Go on", files: [], answers: [])]
        var row = rows(items: [item] + later, live: live, now: now, folds: { $1 && follows })[0]
        if !triggers.isEmpty,
            case .assistant(let segments, let images, let stop, let files, let writes, let ms, let folded, _) = row.kind
        {
            row = row.with(
                .assistant(
                    segments: segments, toolImages: images, stop: stop, files: files, streaming: writes,
                    durationMs: ms, folded: folded, triggers: triggers))
        }
        return row
    }

    private func with(_ kind: Kind) -> ChatRow {
        var row = ChatRow(id: id, kind: kind, gapAbove: gapAbove)
        (row.isLatestTurn, row.isLive, row.work, row.fold, row.isCut, row.cards) =
            (isLatestTurn, isLive, work, fold, isCut, cards)
        return row
    }

    /// Every line of it, from above. `open`: with what its head holds.
    func lines(open: Bool = false, seconds: Int? = 5, width: CGFloat = 393) -> [String] {
        drawn(open: open, seconds: seconds, width: width).nodes.compactMap {
            if case .text(_, let text) = $0 { text.attributed.string } else { nil }
        }
    }

    func drawn(
        open: Bool = false, seconds: Int? = 5, width: CGFloat = 393, size: UIContentSizeCategory = .large
    ) -> ChatRowLayout {
        let traits = UITraitCollection {
            $0.userInterfaceStyle = .light
            $0.preferredContentSizeCategory = size
        }
        return ChatRowLayoutEngine.layout(
            self,
            context: ChatLayoutContext(
                width: width, palette: .resolve(traits), expanded: open ? [ChatRow.turnKey(id)] : [],
                elapsedSec: work == nil ? nil : seconds))
    }
}

extension ProcessStep {
    /// A command by its name, over with `output`, else running.
    static func command(
        _ id: String, _ name: String? = nil, risks: [ToolStepLabel.Risk] = [], failed: Bool = false,
        running: Bool = false, interrupted: Bool = false, thought: String? = nil
    ) -> ProcessStep {
        .tool(
            id: id, name: "bash", summary: name ?? id, isError: failed, output: running ? nil : "ok",
            isRunning: running,
            detail: ToolStepDetail(
                label: ToolStepLabel(verb: .say, target: name ?? id, risks: risks, activity: .command), input: id,
                isCommand: true, counts: StepCount(.command),
                thoughts: thought.map { [.init(id: "th-\(id)", text: $0)] } ?? [], interrupted: interrupted))
    }
}
