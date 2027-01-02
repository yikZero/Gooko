import Foundation

// One assistant turn put together from its stored entries, their results and what the server says of it while it goes on.
// As the desktop's `turnAssembly.ts`: test/fixtures/turn-assembly.json has the cases both must match.

public enum ProcessStep: Sendable, Equatable, Identifiable {
    /// A thought no step came of, or none yet.
    case thinking(id: String, text: String, durationMs: Int? = nil)
    /// `summary` is the row's words ("读取 a.swift"); `detail` keeps the raw input and, while it runs, its last output line.
    case tool(
        id: String, name: String, summary: String, isError: Bool, output: String?, isRunning: Bool,
        detail: ToolStepDetail? = nil)
    /// The conversation was organized into memory by itself while the turn went on; `summary`: what was carried forward.
    case organized(id: String, summary: String)

    public var id: String {
        switch self {
        case .thinking(let id, _, _): id
        case .organized(let id, _): id
        case .tool(let id, _, _, _, _, _, _): id
        }
    }

    var isThinking: Bool { if case .thinking = self { true } else { false } }
    var isOrganized: Bool { if case .organized = self { true } else { false } }
    var isTool: Bool { if case .tool = self { true } else { false } }
}

/// Words go by the id of their first part, which the server keeps from their first letter on.
public enum TurnSegment: Sendable, Equatable, Identifiable {
    case process(id: String, steps: [ProcessStep])
    case text(id: String, markdown: String)

    public var id: String {
        switch self {
        case .process(let id, _): id
        case .text(let id, _): id
        }
    }
}

/// A card its person answered while the turn waited on it (protocol 14: the call's result carries the answers, no message
/// of the person's does). `at`: how many of the turn's segments come before it.
public struct AnsweredCard: Sendable, Equatable {
    public let at: Int
    public var answers: [AnsweredItem]

    public init(at: Int, answers: [AnsweredItem]) {
        self.at = at
        self.answers = answers
    }
}

/// Whether a turn asked with `ask_user` cards, and those that were answered in it, in order.
public struct TurnAsks: Sendable, Equatable {
    public var asked: Bool
    public var cards: [AnsweredCard]

    public init(asked: Bool = false, cards: [AnsweredCard] = []) {
        self.asked = asked
        self.cards = cards
    }

    public var answered: [AnsweredItem] { cards.flatMap(\.answers) }
}

/// What the server says of a turn as a whole.
public struct TurnFacts: Sendable, Equatable {
    /// As on its entries; the live turn has the same (`LiveTurn.id`).
    public var turn: String?
    /// Which of its words stand for it, as its last message or result says.
    public var reply: TurnReply?
    /// Of its newest message.
    public var lastSeq: Int
    /// Its last steps never got a result, and nothing says that they still run.
    public var isCut: Bool
    /// Before which of its segments its last card stands, answered or not: what follows does not join what came before.
    public var cardAt: Int?

    public init(
        turn: String? = nil, reply: TurnReply? = nil, lastSeq: Int = 0, isCut: Bool = false, cardAt: Int? = nil
    ) {
        self.turn = turn
        self.reply = reply
        self.lastSeq = lastSeq
        self.isCut = isCut
        self.cardAt = cardAt
    }
}

/// A turn's segments as its parts come, in order: steps gather until a text closes them, and a text right after a text
/// joins it. The stored parts go through one, then what is being written through another that starts where the stored ones
/// ended: the same rule places both.
struct TurnSegments {
    private(set) var all: [TurnSegment]
    private(set) var cardAt: Int?

    init(_ segments: [TurnSegment] = [], cardAt: Int? = nil) {
        all = segments
        self.cardAt = cardAt
    }

    private var joins: Bool { !all.isEmpty && cardAt != all.count }

    mutating func step(_ step: ProcessStep) {
        if joins, case .process(let id, let steps) = all.last {
            all[all.count - 1] = .process(id: id, steps: steps + [step])
        } else {
            all.append(.process(id: "steps:\(step.id)", steps: [step]))
        }
    }

    /// A blank line between the pieces: each is a paragraph of its own, and a single line break would run the next into
    /// the last one's.
    mutating func text(_ id: String, _ text: String) {
        if joins, case .text(let first, let before) = all.last {
            all[all.count - 1] = .text(id: first, markdown: before + "\n\n" + text)
        } else {
            all.append(.text(id: id, markdown: text))
        }
    }

    /// A card its person is asked with: how many segments come before it.
    mutating func card() -> Int {
        cardAt = all.count
        return all.count
    }

    /// `segments` with the message that is being written after them.
    static func adding(_ parts: [LiveTurn.Part], to segments: [TurnSegment], cardAt: Int?) -> [TurnSegment] {
        guard !parts.isEmpty else { return segments }
        var run = TurnSegments(segments, cardAt: cardAt)
        for part in parts where part.text.contains(where: { !$0.isWhitespace }) {
            if part.isThinking {
                run.step(.thinking(id: part.id, text: part.text.trimmingCharacters(in: .whitespacesAndNewlines)))
            } else {
                run.text(part.id, part.text)
            }
        }
        return run.all
    }
}

extension MessageParser {
    /// The row of a turn goes by the turn, which it has before any of it is stored and which an older page does not change.
    static func turnRowId(_ turn: String) -> String { "turn:\(turn)" }

    /// `id`: of its row. `steps`: what those of its steps without a result do, while it goes on; one that is in neither
    /// does not run.
    public static func buildAssistantTurn(
        id: String? = nil,
        from group: [ProjectedAssistantEntry],
        toolResults: [String: ToolResultSummary],
        compactions: [ProjectedCompactionEntry] = [],
        steps live: [String: LiveTurn.Step] = [:]
    ) -> DisplayItem? {
        guard let first = group.first else { return nil }
        let rowId = id ?? first.turn.map(turnRowId) ?? (first.id.isEmpty ? "turn-\(first.seq)" : first.id)
        var run = TurnSegments()
        var rawToolImages: [AssistantToolImage] = []
        var seenFileIds: Set<String> = []
        var stop: EntryStop?
        var facts = TurnFacts(turn: first.turn)
        var asks = TurnAsks()
        var turnFiles: [String: FileObject] = [:]
        var embeddedFileIds = Set<String>()
        var embeddedSourcePaths = Set<String>()
        // How long the turn has taken and which words stand for it, as its last message or result says.
        var last: (seq: Int, turnMs: Int?) = (0, nil)
        var latestMs: Double?
        /// The thoughts a step came of, which are told with it.
        let led = Set(
            group.flatMap { entry in
                entry.parts.flatMap { part -> [String] in
                    if case .toolCall(_, _, _, _, _, let thoughts?, _) = part { thoughts } else { [] }
                }
            })
        var thoughts: [String: ToolStepDetail.Thought] = [:]

        func recordTimestamp(_ ms: Double?) {
            guard let ms, ms.isFinite, ms > 0 else { return }
            if latestMs == nil || ms > latestMs! { latestMs = ms }
        }

        var organized = compactions[...]
        func organizedBefore(_ seq: Int) {
            while let next = organized.first, next.seq < seq {
                organized.removeFirst()
                run.step(.organized(id: next.id, summary: next.summary.trimmingCharacters(in: .whitespacesAndNewlines)))
            }
        }

        for entry in group {
            organizedBefore(entry.seq)
            recordTimestamp(entry.timestamp)
            facts.lastSeq = entry.seq
            if entry.seq > last.seq {
                last = (entry.seq, entry.turnMs)
                facts.reply = entry.reply
            }
            // The message's thinking time is its first thought's.
            var thinkingMs = entry.thinkingMs
            // Always from the latest entry of the turn, so a clean concluding reply clears any prior stop.
            stop = entry.stop
            facts.isCut = false

            for (idx, part) in entry.parts.enumerated() {
                switch part {
                case .thinking(let text, let partId):
                    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
                    guard !trimmed.isEmpty else { continue }
                    let id = partId ?? "\(entry.id):\(idx)"
                    let took = thinkingMs
                    thinkingMs = nil
                    if led.contains(id) {
                        thoughts[id] = ToolStepDetail.Thought(id: id, text: trimmed, durationMs: took)
                    } else {
                        run.step(.thinking(id: id, text: trimmed, durationMs: took))
                    }
                case .toolCall(let callId, let name, let args, let label, let questions, let ledBy, let counts):
                    let result = toolResults[callId]
                    if let result, result.seq > last.seq {
                        last = (result.seq, result.turnMs)
                        facts.reply = result.reply
                    }
                    // A question that was asked is a card, not a step; an `ask_user` call that failed is a failed step.
                    if name == "ask_user", let questions, !questions.isEmpty, result?.isError != true {
                        asks.asked = true
                        let at = run.card()
                        facts.cardAt = at
                        if let result, !result.answers.isEmpty {
                            // Asked one right after the other, they are one receipt.
                            if asks.cards.last?.at == at {
                                asks.cards[asks.cards.count - 1].answers += result.answers
                            } else {
                                asks.cards.append(AnsweredCard(at: at, answers: result.answers))
                            }
                        }
                        continue
                    }
                    recordTimestamp(result?.timestampMs)
                    let now = result == nil ? live[callId] : nil
                    if result == nil, now == nil { facts.isCut = true }
                    run.step(
                        .tool(
                            id: callId,
                            name: name,
                            summary: label.text,
                            isError: result?.isError ?? false,
                            output: result?.output.isEmpty == false ? String(result!.output.prefix(2000)) : nil,
                            isRunning: now != nil,
                            detail: ToolStepDetail(
                                label: label,
                                input: ToolStepLabel.rawInput(args),
                                isCommand: ToolStepLabel.isCommand(args),
                                counts: counts,
                                hasOutput: now?.tail?.isEmpty == false,
                                waitsForRoom: now?.waitsForRoom ?? false,
                                // The server has worked the time out (measured, else from the stored times).
                                durationMs: result?.durationMs,
                                thoughts: (ledBy ?? []).compactMap { thoughts[$0] },
                                receipt: result?.receipt,
                                interrupted: result.map { $0.ended == .stopped || $0.ended == .cut } ?? (now == nil),
                                nestedCalls: result?.nestedCalls ?? [],
                                nestedCallsComplete: result?.nestedCallsComplete ?? true
                            )
                        ))
                    guard let result, !result.files.isEmpty else { continue }
                    // `read` names the file in its arguments, not its result: the answer that shows that file hides this copy.
                    let readPath = name == "read" ? args["path"]?.stringValue : nil
                    for (fileIdx, item) in result.files.enumerated()
                    where item.file.isRenderableInlineImage && seenFileIds.insert(item.file.id).inserted {
                        rawToolImages.append(
                            AssistantToolImage(
                                id: "\(callId)-\(item.file.id)-\(fileIdx)",
                                name: name,
                                file: item.file,
                                source: item.source,
                                sourcePath: item.file.sourcePath ?? readPath,
                                callId: callId
                            ))
                    }
                case .text(let text, let partId):
                    guard text.contains(where: { !$0.isWhitespace }) else { continue }
                    run.text(partId ?? "\(entry.id):\(idx)", text)
                    turnFiles.merge(entry.files ?? [:]) { _, new in new }
                    for fid in entry.embeddedFileIds ?? [] {
                        embeddedFileIds.insert(fid)
                        if let path = entry.files?[fid]?.sourcePath { embeddedSourcePaths.insert(path) }
                    }
                }
            }
        }
        organizedBefore(.max)

        // One that the answer's Markdown embeds is in the answer.
        let toolImages = rawToolImages.filter { !$0.isShown(byFiles: embeddedFileIds, from: embeddedSourcePaths) }
        // The last message of the turn says whose turn it is: one that follows without a line clears the line before it.
        let todo = group.last?.todo
        let isAside = run.all.allSatisfy { segment in
            if case .process(_, let steps) = segment { steps.allSatisfy(\.isOrganized) } else { false }
        }
        guard !isAside || !toolImages.isEmpty || stop != nil || todo != nil || asks.asked else { return nil }
        return .assistant(
            id: rowId,
            segments: run.all,
            toolImages: toolImages,
            stop: stop,
            files: turnFiles,
            durationMs: last.turnMs,
            todo: todo,
            timestampMs: latestMs,
            asks: asks,
            facts: facts
        )
    }
}
