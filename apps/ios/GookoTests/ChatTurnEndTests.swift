import SwiftUI
import Testing

@testable import Gooko

/// What is felt as a turn ends: a success only for one that is.
@MainActor
@Suite("The end of a turn, felt")
struct ChatTurnEndTests {
    private static let turn = ConversationState(
        running: true, streaming: true, turnStartedAt: 1000, model: nil, thinkingLevel: nil)

    private static func answer(
        _ stop: EntryStop? = nil, call: String? = nil
    ) -> ProjectedEntry {
        let step = ToolStepLabel(verb: .run, target: "make", activity: .command)
        return .assistant(
            ProjectedAssistantEntry(
                seq: 2, id: "a",
                parts: [.text(text: "Done.")]
                    + (call.map { [.toolCall(callId: "c", name: $0, args: .object([:]), step: step)] }
                        ?? []),
                stop: stop, expectingTools: call == nil ? nil : true))
    }

    /// A turn that goes on, then `entries` and its end.
    private func felt(
        _ entries: [ProjectedEntry], pressing stop: Bool = false, refused: Bool = false
    ) -> SensoryFeedback? {
        let conversation = ConversationViewModel(id: "s-1")
        conversation.applySnapshot(
            SnapshotPayload(
                conversation: "s-1", epoch: 1, seq: 1,
                entries: [.user(ProjectedUserEntry(seq: 1, id: "u", text: "Go"))],
                total: 1, state: Self.turn, draft: .empty))
        if stop {
            conversation.beginStopping()
            conversation.stopAnswered(failed: refused)
        }
        entries.forEach(conversation.applyEntry)
        conversation.applyState(.idle)
        return conversation.feedback(atEndOf: Self.turn)
    }

    @Test("A whole answer is a success, one that failed, was cut off or never came whole an error")
    func byItsEnding() {
        #expect(felt([Self.answer()]) == .success)
        #expect(felt([Self.answer(.error(message: "Overloaded", raw: "529"))]) == .error)
        #expect(felt([Self.answer(.length)]) == .error)
        #expect(felt([Self.answer(.aborted(leakedToolCall: "bash"))]) == .error)
        // The computer went down in the middle of a call.
        #expect(felt([Self.answer(call: "bash")]) == .error)
    }

    @Test("A turn stopped here, felt as Stop was pressed, says nothing at its end, whatever it left")
    func stopped() {
        #expect(felt([Self.answer(.aborted())], pressing: true) == nil)
        #expect(felt([], pressing: true) == nil)
        #expect(felt([Self.answer(call: "bash")], pressing: true) == nil)
        // It was over as Stop was pressed.
        #expect(felt([Self.answer()], pressing: true) == nil)
        // Stopped on the computer.
        #expect(felt([Self.answer(.aborted())]) == nil)
        // The Stop did not get through, and the turn went on to its end.
        #expect(felt([Self.answer()], pressing: true, refused: true) == .success)
    }

    @Test("Only the turn Stop was pressed for says nothing")
    func theNextTurn() {
        let conversation = ConversationViewModel(id: "s-1")
        conversation.applyState(Self.turn)
        conversation.beginStopping()
        conversation.stopAnswered(failed: false)
        conversation.applyState(.idle)
        let next = ConversationState(
            running: true, streaming: true, turnStartedAt: 2000, model: nil, thinkingLevel: nil)
        conversation.applyState(next)
        conversation.applyEntry(Self.answer())
        conversation.applyState(.idle)
        #expect(conversation.feedback(atEndOf: next) == .success)
    }

    @Test("A turn that ends with a question is felt once, by its card")
    func asks() {
        let answered = MessageParser.buildDisplayItems(from: [Self.answer()]).last
        #expect(SensoryFeedback.turnEnded(answered, stoppedHere: false, asks: true) == nil)
        #expect(SensoryFeedback.turnEnded(answered, stoppedHere: false, asks: false) == .success)
    }

    @Test("A turn that ends by asking for a secret is felt once, by its card, which comes before the end does")
    func asksForASecret() {
        let conversation = ConversationViewModel(id: "s-1")
        conversation.applySnapshot(
            SnapshotPayload(
                conversation: "s-1", epoch: 1, seq: 2, entries: [Self.answer()], total: 1, state: Self.turn,
                draft: .empty))
        let request: JSONValue = .object([
            "id": .string("req-1"), "conversationId": .string("s-1"), "name": .string("API_KEY"),
            "suggestedScope": .string("hour"), "existsInKeychain": .bool(false), "createdAt": .number(1000),
        ])
        conversation.applyLiveEvent(
            .object([
                "type": .string("gooko_dock"),
                "dock": .object([
                    "queue": .array([]), "handoff": .array([]), "notes": .array([]), "notices": .array([]),
                    "attention": .array([
                        .object([
                            "id": .string("req-1"), "kind": .string("secret"), "createdAt": .number(1000),
                            "payload": request,
                        ])
                    ]),
                ]),
            ]))
        #expect(conversation.pendingSecretRequest != nil)
        conversation.applyState(.idle)
        #expect(conversation.feedback(atEndOf: Self.turn) == nil)
    }
}
