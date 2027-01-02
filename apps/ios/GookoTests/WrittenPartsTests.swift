import Foundation
import Testing

@testable import Gooko

/// The message that is being written is drawn with what is stored of its turn (`TurnSegments.adding`): every part goes by
/// the id it keeps once it is stored, so nothing is drawn anew then.
@Suite("The parts being written")
@MainActor
struct WrittenPartsTests {
    private static func rows(_ segments: [TurnSegment]) -> [String] {
        segments.map { segment in
            switch segment {
            case .process(let id, let steps): "\(id)[\(steps.map(\.id).joined(separator: ","))]"
            case .text(let id, _): id
            }
        }
    }

    private static func adding(_ parts: LiveTurn.Part..., to stored: [TurnSegment] = [], cardAt: Int? = nil)
        -> [TurnSegment]
    {
        TurnSegments.adding(parts, to: stored, cardAt: cardAt)
    }

    @Test("A thought joins the steps before it, and words are a piece of their own")
    func places() {
        let stored: [TurnSegment] = [.process(id: "p", steps: [.command("c1")])]
        #expect(Self.rows(Self.adding(.thought("Hm."), to: stored)) == ["p[c1,th]"])
        #expect(Self.rows(Self.adding(.thought("Hm."), .said("Here"), to: stored)) == ["p[c1,th]", "p"])
        // Whitespace is nothing to show.
        #expect(Self.adding(.said(" \n"), to: stored) == stored)
        // What follows an answered card is not of the words before it.
        let asked: [TurnSegment] = [.text(id: "w", markdown: "Which?")]
        #expect(Self.rows(Self.adding(.said("Blue."), to: asked, cardAt: 1)) == ["w", "p"])
    }

    @Test("Text written in two blocks with no step between is one piece, each block a paragraph, as once it is stored")
    func joinsText() {
        let written = Self.adding(.said("First.", "a"), .thought("  "), .said("Second.", "b"))
        #expect(written == [.text(id: "a", markdown: "First.\n\nSecond.")])
        let stored = MessageParser.buildAssistantTurn(
            from: [
                ProjectedAssistantEntry(
                    seq: 1, id: "a1",
                    parts: [
                        .text(text: "First.", id: "a"), .thinking(text: "  ", id: "t"), .text(text: "Second.", id: "b"),
                    ])
            ], toolResults: [:])
        guard case .assistant(_, let segments, _, _, _, _, _, _, _, _)? = stored else {
            Issue.record("no turn")
            return
        }
        #expect(segments == written)
    }

    @Test("Why a command waits for room is not left behind as its output once it has started")
    func waitEnds() {
        let view = ConversationViewModel(id: "s-1")
        let entry = ProjectedEntry.assistant(
            ProjectedAssistantEntry(
                seq: 1, id: "a",
                parts: [.toolCall(callId: "c1", name: "bash", args: .object([:]), step: .unlabeled("bash"))],
                turn: "u"))
        func detail() -> ToolStepDetail? {
            guard case .assistant(_, let segments, _, _, _, _, _, _, _, _)? = view.displayItems.last,
                case .process(_, let steps)? = segments.first,
                case .tool(_, _, _, _, _, true, let detail)? = steps.first
            else { return nil }
            return detail
        }
        /// In the sheet of that step.
        func output() -> String? {
            let rows = ChatRow.rows(items: view.displayItems, live: view.turn)
            return ChatStepsModel(.step("c1"), rows: rows, names: StepNames(), live: view.turn)?.output(of: "c1")
        }
        func turn(_ step: LiveTurn.Step) -> LiveTurn {
            LiveTurn(
                id: "u", clock: .stands(ms: 0), now: .working(calls: ["c1"]), since: 0, steps: ["c1": step])
        }
        view.tell(turn(.init(state: .runs, startedAt: 1, tail: "Busy", waitsForRoom: true)), [entry])
        #expect(detail()?.waitsForRoom == true && output() == "Busy")
        view.tell(turn(.init(state: .runs, startedAt: 1, tail: nil, waitsForRoom: false)))
        #expect(detail()?.waitsForRoom == false && output() == nil)
    }
}
