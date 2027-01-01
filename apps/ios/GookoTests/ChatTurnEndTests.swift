import SwiftUI
import Testing

@testable import Gooko

/// What is felt as a turn ends: a success only for one that is.
@MainActor
@Suite("The end of a turn, felt")
struct ChatTurnEndTests {
    private static func answer(_ stop: EntryStop? = nil, call: String? = nil) -> ProjectedEntry {
        let step = ToolStepLabel(verb: .run, target: "make", activity: .command)
        return .assistant(
            ProjectedAssistantEntry(
                seq: 2, id: "a",
                parts: [.text(text: "Done.", id: "p")]
                    + (call.map { [.toolCall(callId: "c", name: $0, args: .object([:]), step: step)] } ?? []),
                stop: stop, turn: "u", reply: TurnReply(from: "p", done: stop == nil && call == nil)))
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
                total: 1, state: .idle, turn: LiveTurn.at(id: "u").wire))
        if stop {
            conversation.beginStopping()
            conversation.stopAnswered(failed: refused)
        }
        conversation.tell(nil, entries)
        return conversation.feedbackAtEnd()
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
        conversation.tell(.at(id: "u0"))
        conversation.beginStopping()
        conversation.stopAnswered(failed: false)
        conversation.tell(nil)
        conversation.tell(.at(id: "u"))
        conversation.tell(nil, [Self.answer()])
        #expect(conversation.feedbackAtEnd() == .success)
    }

    @Test("For its person a turn is over with its answer: no Stop is offered while the computer still tidies up")
    func overWithItsAnswer() {
        let conversation = ConversationViewModel(id: "s-1")
        conversation.tell(.saying("Done.", id: "u"))
        #expect(conversation.isAtWork && conversation.canStop)
        conversation.tell(.at(.closing(answered: true), id: "u"), [Self.answer()])
        #expect(!conversation.isAtWork && !conversation.canStop && conversation.isAnswered)
        #expect(conversation.feedbackAtEnd() == .success)
        // What looked at the answer sent it back to work.
        conversation.tell(.at(.thinking(part: nil), id: "u"))
        #expect(conversation.isAtWork && conversation.canStop && !conversation.isAnswered)
        // One that ends without an answer has not said how yet.
        conversation.tell(.at(.closing(answered: false), id: "u"))
        #expect(conversation.isAtWork)
    }

    @Test("A turn that ends with a question is felt once, by its card")
    func asks() {
        let answered = MessageParser.buildDisplayItems(from: [Self.answer()]).last
        #expect(SensoryFeedback.turnEnded(answered, stoppedHere: false, asks: true) == nil)
        #expect(SensoryFeedback.turnEnded(answered, stoppedHere: false, asks: false) == .success)
    }

    @Test("A turn that ends by asking for a secret is felt once, by its card, which comes before the end does")
    func asksForASecret() throws {
        let conversation = ConversationViewModel(id: "s-1")
        conversation.tell(.at(id: "u"), [Self.answer()])
        conversation.applyDock(
            frame: try .read(
                #"""
                {"queue":[],"handoff":[],"notes":[],"notices":[],"attention":[{"id":"req-1","kind":"secret","createdAt":1000,
                "payload":{"id":"req-1","conversationId":"s-1","name":"API_KEY","suggestedScope":"hour",
                "existsInKeychain":false,"createdAt":1000}}]}
                """#))
        #expect(conversation.pendingSecretRequest != nil)
        conversation.tell(nil)
        #expect(conversation.feedbackAtEnd() == nil)
    }
}
