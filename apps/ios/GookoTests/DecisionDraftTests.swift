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
        draft.go(to: 1, of: card(asked, question("q2")))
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

    // MARK: What a tap sends

    private func card(_ questions: AskQuestion..., update: String? = nil) -> PendingDecisionBatch {
        PendingDecisionBatch(callId: "call-1", questions: questions, updateRequest: update)
    }

    /// The words that would be sent, for each question.
    private func words(_ reply: DecisionReply?) -> [String]? {
        guard case .answers(let items) = reply else { return nil }
        return items.map(\.answer)
    }

    @Test("One question to approve or decline is answered by the tap, and offers neither Skip nor Submit")
    func oneApproval() {
        let asked = question("q", kind: .approval)
        let only = card(asked)
        for (button, said) in [(DecisionButton.approve, "decision.approve"), (.decline, "decision.decline")] {
            var draft = DecisionDraft(callId: "call-1")
            #expect(draft.bar(for: asked, of: only) == .approval)
            #expect(words(draft.press(button, on: asked, of: only)) == [L10n.t(said)])
            #expect(draft.sending == button)
        }
    }

    @Test("Approving an update starts it, declining it is an answer")
    func update() {
        let asked = question("q", kind: .approval)
        let only = card(asked, update: "req-1")
        var draft = DecisionDraft(callId: "call-1")
        #expect(draft.press(.approve, on: asked, of: only) == .startUpdate("req-1"))
        draft.settle("The server is busy")
        #expect(words(draft.press(.decline, on: asked, of: only)) == [L10n.t("decision.decline")])
    }

    @Test("One choice is answered by the tap, with the words written before; words alone need Send")
    func oneChoice() {
        let asked = question("q")
        let only = card(asked)
        var draft = DecisionDraft(callId: "call-1")
        #expect(draft.bar(for: asked, of: only) == .skip)
        #expect(words(draft.press(.option("b"), on: asked, of: only)) == ["b"])

        draft = DecisionDraft(callId: "call-1")
        draft.write("  ", on: asked)
        #expect(draft.bar(for: asked, of: only) == .skip)
        draft.write("after the release", on: asked)
        #expect(draft.bar(for: asked, of: only) == .send)
        var alone = draft
        #expect(words(alone.press(.submit, on: asked, of: only)) == ["after the release"])
        #expect(
            words(draft.press(.option("b"), on: asked, of: only))
                == [["b", "after the release"].joined(separator: L10n.t("tool.listSeparator"))])
    }

    @Test("Skip answers the one question at once, and says that it was skipped")
    func skipsAtOnce() {
        let asked = question("q")
        var draft = DecisionDraft(callId: "call-1")
        guard case .answers(let items) = draft.press(.skip, on: asked, of: card(asked)) else {
            Issue.record("Skip sent nothing")
            return
        }
        #expect(items.map(\.isSkipped) == [true])
        #expect(draft.sending == .skip)
    }

    @Test("Where several options may be chosen, a tap chooses and only Submit sends")
    func severalOptions() {
        let asked = question("q", multiSelect: true)
        let only = card(asked)
        var draft = DecisionDraft(callId: "call-1")
        #expect(draft.bar(for: asked, of: only) == .steps)
        #expect(draft.press(.submit, on: asked, of: only) == nil)
        #expect(draft.press(.option("a"), on: asked, of: only) == nil)
        #expect(draft.press(.option("c"), on: asked, of: only) == nil)
        #expect(draft.sending == nil)
        #expect(
            words(draft.press(.submit, on: asked, of: only))
                == [["a", "c"].joined(separator: L10n.t("tool.listSeparator"))])
    }

    @Test("Of several questions nothing goes until all are answered: by Submit, or by Skip on the last")
    func severalQuestions() {
        let (first, last) = (question("q1"), question("q2", kind: .approval))
        let both = card(first, last)
        let start = ContinuousClock.now
        let later = start + .seconds(2)
        var draft = DecisionDraft(callId: "call-1")
        #expect(draft.bar(for: last, of: both) == .steps)
        #expect(draft.press(.approve, on: last, of: both, at: start) == nil)
        #expect(draft.press(.submit, on: last, of: both, at: start) == nil)
        #expect(draft.press(.option("a"), on: first, of: both, at: start) == nil)
        var skipped = draft
        #expect(words(draft.press(.submit, on: last, of: both, at: later)) == ["a", L10n.t("decision.approve")])
        #expect(skipped.press(.skip, on: first, of: both, at: later) == nil)
        #expect(
            words(skipped.press(.skip, on: last, of: both, at: later + .seconds(2)))
                == [L10n.t("common.skip"), L10n.t("common.skip")])
    }

    @Test("A tap that answers a question moves on to the next; the last waits for Submit, and several options for Next")
    func movesOn() {
        let questions = [
            question("choice"), question("yes", kind: .approval), question("many", multiSelect: true), question("last"),
        ]
        let all = PendingDecisionBatch(callId: "call-1", questions: questions)
        var now = ContinuousClock.now
        var draft = DecisionDraft(callId: "call-1")
        func tap(_ button: DecisionButton) {
            #expect(draft.press(button, on: questions[draft.index], of: all, at: now) == nil)
            now += .seconds(1)
        }
        tap(.option("a"))
        #expect(draft.index == 1)
        tap(.decline)
        #expect(draft.index == 2)
        tap(.option("a"))
        tap(.option("b"))
        #expect(draft.index == 2)
        draft.go(to: 3, of: all, at: now)
        now += .seconds(1)
        tap(.option("c"))
        #expect(draft.index == 3)
        #expect(draft.sending == nil)
        // Back to the first, to answer it otherwise.
        draft.go(to: 0, of: all, at: now)
        now += .seconds(1)
        #expect(draft.index == 0)
        #expect(draft.isChosen("a", in: questions[0]))
        tap(.option("b"))
        #expect(draft.index == 1)
        #expect(draft.approval(of: questions[1]) == false)
        #expect(
            words(draft.press(.submit, on: questions[3], of: all, at: now))
                == [
                    "b", L10n.t("decision.decline"), ["a", "b"].joined(separator: L10n.t("tool.listSeparator")), "c",
                ])
    }

    @Test("A second tap on the heels of the one that moved on does nothing to the next question")
    func secondTapAfterMovingOn() {
        let questions = [question("one"), question("two"), question("three")]
        let all = PendingDecisionBatch(callId: "call-1", questions: questions)
        for button in [DecisionButton.option("a"), .skip] {
            let now = ContinuousClock.now
            var draft = DecisionDraft(callId: "call-1")
            _ = draft.press(button, on: questions[0], of: all, at: now)
            let moved = draft
            // The place of Skip is taken by Previous on the next question.
            draft.go(to: 0, of: all, at: now + .milliseconds(300))
            _ = draft.press(button, on: questions[1], of: all, at: now + .milliseconds(300))
            #expect(draft == moved)
            _ = draft.press(button, on: questions[1], of: all, at: now + .milliseconds(600))
            #expect(draft.index == 2)
        }
        // Nor is Submit pressed with Next, whose place it has on the last question.
        let now = ContinuousClock.now
        var draft = DecisionDraft(callId: "call-1")
        for (step, asked) in questions.enumerated() {
            #expect(draft.press(.option("a"), on: asked, of: all, at: now + .seconds(step)) == nil)
        }
        draft.go(to: 1, of: all, at: now + .seconds(4))
        draft.go(to: 2, of: all, at: now + .seconds(5))
        #expect(draft.press(.submit, on: questions[2], of: all, at: now + .seconds(5.3)) == nil)
        #expect(draft.press(.submit, on: questions[2], of: all, at: now + .seconds(6)) != nil)
    }

    @Test("While an answer is on its way no tap sends another or changes it")
    func secondTap() {
        let asked = question("q")
        let only = card(asked)
        var draft = DecisionDraft(callId: "call-1")
        #expect(draft.press(.option("a"), on: asked, of: only) != nil)
        let sent = draft
        for button in [DecisionButton.option("a"), .option("b"), .skip, .submit] {
            #expect(draft.press(button, on: asked, of: only) == nil)
        }
        #expect(draft == sent)
    }

    @Test("An answer that did not go says why, and the same tap or another sends again")
    func sentAgain() {
        let asked = question("q")
        let only = card(asked)
        var draft = DecisionDraft(callId: "call-1")
        draft.write("soon", on: asked)
        let first = draft.press(.option("a"), on: asked, of: only)
        draft.settle("offline")
        #expect(draft.notSent == "offline")
        #expect(draft.sending == nil)
        // The very same words: they go under the key of the first try, and the host takes them once.
        #expect(draft.press(.option("a"), on: asked, of: only) == first)
        #expect(draft.notSent == nil)
        draft.settle("offline")
        #expect(
            words(draft.press(.option("b"), on: asked, of: only))
                == [["b", "soon"].joined(separator: L10n.t("tool.listSeparator"))])
        draft.settle(nil)
        #expect(draft.notSent == nil)
    }

    @Test("Own words sent after an option did not go are sent without that option")
    func wordsAfterAFailedTap() {
        let asked = question("q")
        let only = card(asked)
        var draft = DecisionDraft(callId: "call-1")
        _ = draft.press(.option("a"), on: asked, of: only)
        draft.settle("offline")
        draft.write("neither", on: asked)
        #expect(words(draft.press(.submit, on: asked, of: only)) == ["neither"])
    }

    @Test("A card stays up while its sheet waits for the host, and with the reason if the answer did not go")
    func staysForTheReason() {
        let asked = question("q")
        // The host has taken the answer, the turn it starts runs, and no confirmation came yet.
        let taken = PendingDecisionBatch(callId: "call-1", questions: [asked], submitting: true)
        var draft = DecisionDraft(callId: "call-1")
        _ = draft.press(.option("a"), on: asked, of: taken)
        #expect(taken.isShown(isGenerating: true, sheetWaits: true, isAnswering: true, draft: draft))
        #expect(!taken.isShown(isGenerating: true, sheetWaits: false, isAnswering: true, draft: draft))
        // The connection was lost then.
        draft.settle("no confirmation")
        #expect(taken.isShown(isGenerating: true, sheetWaits: false, isAnswering: false, draft: draft))
        let next = PendingDecisionBatch(callId: "call-2", questions: [asked], submitting: true)
        #expect(!next.isShown(isGenerating: false, sheetWaits: false, isAnswering: false, draft: draft))
        draft.forgetFailure()
        #expect(!taken.isShown(isGenerating: false, sheetWaits: false, isAnswering: false, draft: draft))
    }
}
