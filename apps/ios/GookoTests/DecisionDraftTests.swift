import Foundation
import Testing
@testable import Gooko

/// What is filled in on a question card before it is sent.
@Suite("Question card draft")
struct DecisionDraftTests {
    private func question(
        _ id: String, kind: AskQuestionKind = .decision, multiSelect: Bool = false
    ) -> AskQuestion {
        AskQuestion(
            id: id, callId: "call-1", index: 0, header: nil, question: "Which one?", kind: kind,
            multiSelect: multiSelect,
            options: ["a", "b", "c"].map { AskOption(id: $0, title: $0) }, facts: [])
    }

    @Test("A card put away for later opens with what was filled in; another card opens empty")
    @MainActor
    func keptWithTheConversation() {
        let conversation = ConversationViewModel(id: "main")
        let asked = question("q1")
        var draft = conversation.decisionDraft(for: "call-1")
        draft.choose("b", in: asked)
        draft.write("after the release", on: asked)
        draft.index = 1
        conversation.decisionDraft = draft
        let reopened = conversation.decisionDraft(for: "call-1")
        #expect(reopened.answer(to: asked) == .choice(option: "b", text: "after the release"))
        #expect(reopened.index == 1)
        #expect(conversation.decisionDraft(for: "call-2") == DecisionDraft(callId: "call-2"))
    }

    @Test("One option replaces another, several add up in the order shown, and a note alone is an answer")
    func choosing() {
        var draft = DecisionDraft(callId: "call-1")
        let one = question("one")
        #expect(draft.answer(to: one) == nil)
        draft.choose("a", in: one)
        draft.choose("c", in: one)
        #expect(draft.answer(to: one) == .choice(option: "c"))
        let several = question("several", multiSelect: true)
        for option in ["c", "a", "b", "b"] { draft.choose(option, in: several) }
        #expect(draft.answer(to: several) == .choice(options: ["a", "c"]))
        let noted = question("noted")
        draft.write("  ", on: noted)
        #expect(draft.answer(to: noted) == nil)
        draft.write(" neither ", on: noted)
        #expect(draft.answer(to: noted) == .choice(text: "neither"))
    }

    @Test("Answers whose confirmation was lost are not said to be unsent: they may have arrived")
    func failures() {
        let unconfirmed = DecisionDraft.failure(of: .unknown("Disconnected"))
        #expect(unconfirmed == L10n.t("decision.unconfirmed"))
        #expect(DecisionDraft.failure(of: .notSent("offline")) == L10n.t("decision.submitFailed", "offline"))
        #expect(DecisionDraft.failure(of: .accepted) == nil)
        #expect(DecisionDraft.failure(of: .duplicate) == nil)
    }

    @Test("Skipping takes the answer back, and answering takes the skip back")
    func skipping() {
        var draft = DecisionDraft(callId: "call-1")
        let approval = question("approval", kind: .approval)
        draft.approve(true, approval)
        draft.skip(approval)
        #expect(draft.answer(to: approval) == .skip)
        #expect(draft.approval(of: approval) == nil)
        draft.approve(false, approval)
        #expect(draft.answer(to: approval) == .decline)
        let written = question("written")
        draft.skip(written)
        draft.write("one more thing", on: written)
        #expect(draft.answer(to: written) == .choice(text: "one more thing"))
    }
}
