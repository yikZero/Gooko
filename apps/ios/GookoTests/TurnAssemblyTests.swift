import Foundation
import Testing

@testable import Gooko

/// One assistant turn put together from its stored entries, their tool results and what streams now, said in the words
/// of test/fixtures/turn-assembly.json: the cases the desktop app runs too (test/turn-assembly.test.ts), so a turn has
/// the same steps, states, times, receipts and ending in both apps.
@Suite("Turn assembly")
struct TurnAssemblyTests {
    private struct Case: Decodable {
        struct Input: Decodable {
            let entries: [ProjectedEntry]
            let streaming: Bool
            let parts: JSONValue?
            let steps: JSONValue?

            /// The turn as its server tells of it.
            var live: LiveTurn? {
                guard streaming else { return nil }
                return LiveTurn(
                    wire: .object([
                        "now": .object(["is": "closing", "since": .number(0)]), "clock": .object(["ms": .number(0)]),
                        "answer": .object(["parts": parts ?? .array([])]), "steps": steps ?? .object([:]),
                    ]))
            }
        }

        struct Step: Decodable, Equatable {
            let kind: String
            var text: String? = nil
            var id: String? = nil
            var status: String? = nil
            var interrupted: Bool? = nil
            var durationMs: Int? = nil
        }

        struct Segment: Decodable, Equatable {
            let kind: String
            var steps: [Step]? = nil
            var text: String? = nil
        }

        struct Turn: Decodable {
            let segments: [Segment]
            let stop: String?
            let todo: String?
            let images: [String]?
            let asks: [String]?
            let answers: [AnsweredItem]?
            let receipts: [ToolReceipt]?
            let durationMs: Int?
        }

        let name: String
        let rule: String
        let input: Input
        let turn: Turn
    }

    /// What this app makes of a case, in the fixture's words.
    private struct Assembled {
        let segments: [Case.Segment]
        let stop: String?
        let todo: String?
        let images: [String]
        let asked: Bool
        let answers: [AnsweredItem]
        let receipts: [ToolReceipt]
        let durationMs: Int?
    }

    @Test("Puts a turn together like the desktop app")
    func sharedCases() throws {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(
            "../../../test/fixtures/turn-assembly.json")
        let cases = try JSONDecoder().decode([Case].self, from: Data(contentsOf: file))
        #expect(cases.count > 10)
        for item in cases {
            guard let turn = Self.assemble(item.input) else {
                Issue.record("\(item.name): no turn")
                continue
            }
            #expect(turn.segments == item.turn.segments, "\(item.name): \(item.rule)")
            #expect(turn.receipts == (item.turn.receipts ?? []), "\(item.name): what the turn kept")
            #expect(turn.stop == item.turn.stop, "\(item.name): how it stopped")
            #expect(turn.todo == item.turn.todo, "\(item.name): its to-do line")
            #expect(turn.images == (item.turn.images ?? []), "\(item.name): the tool pictures left to show")
            #expect(turn.asked == !(item.turn.asks ?? []).isEmpty, "\(item.name): a question asked as a card")
            #expect(turn.answers == (item.turn.answers ?? []), "\(item.name): what its cards got while it waited")
            #expect(turn.durationMs == item.turn.durationMs, "\(item.name): how long it took")
        }
    }

    private static func assemble(_ input: Case.Input) -> Assembled? {
        let assistants = input.entries.compactMap { entry -> ProjectedAssistantEntry? in
            if case .assistant(let assistant) = entry { assistant } else { nil }
        }
        let compactions = input.entries.compactMap { entry -> ProjectedCompactionEntry? in
            if case .compaction(let compaction) = entry { compaction } else { nil }
        }
        var results: [String: ToolResultSummary] = [:]
        for entry in input.entries {
            if let extracted = MessageParser.extractToolResult(from: entry) {
                results[extracted.callId] = extracted.summary
            }
        }
        guard
            case .assistant(
                _, let stored, let toolImages, let stop, _, let durationMs, let todo, _, let asks, let facts) =
                MessageParser.buildAssistantTurn(
                    from: assistants, toolResults: results, compactions: compactions, steps: input.live?.steps ?? [:])
        else { return nil }
        return Assembled(
            segments: TurnSegments.adding(input.live?.parts ?? [], to: stored, cardAt: facts.cardAt)
                .map(describeSegment),
            stop: stopName(stop, isCut: facts.isCut),
            todo: todo,
            images: toolImages.map(\.file.id),
            asked: asks.asked,
            answers: asks.answered,
            receipts: TurnReceipts.of(stored),
            // A turn that goes on has its clock instead.
            durationMs: input.streaming ? nil : durationMs
        )
    }

    private static func stopName(_ stop: EntryStop?, isCut: Bool) -> String? {
        switch stop {
        case .aborted?: "aborted"
        case .length?: "length"
        case .error?: "error"
        case nil: isCut ? "cut" : nil
        }
    }

    private static func describeSegment(_ segment: TurnSegment) -> Case.Segment {
        switch segment {
        case .text(_, let markdown):
            return Case.Segment(kind: "text", text: markdown)
        case .process(_, let steps):
            return Case.Segment(kind: "process", steps: steps.map(describeStep))
        }
    }

    private static func describeStep(_ step: ProcessStep) -> Case.Step {
        switch step {
        case .thinking(_, let text, let durationMs):
            return Case.Step(kind: "thinking", text: text, durationMs: durationMs)
        case .organized(let id, _):
            return Case.Step(kind: "organized", id: id)
        case .tool(let id, _, _, let isError, _, let isRunning, let detail):
            if isRunning { return Case.Step(kind: "tool", id: id, status: "running") }
            // A call left without its result was broken off, like one a stop ended.
            let interrupted = detail?.interrupted == true
            return Case.Step(
                kind: "tool", id: id, status: isError || interrupted ? "error" : "success",
                interrupted: interrupted ? true : nil, durationMs: detail?.durationMs)
        }
    }
}
