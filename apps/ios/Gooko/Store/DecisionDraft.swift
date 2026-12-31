import Foundation

/// A button of a question card.
enum DecisionButton: Equatable {
    case approve, decline, skip, submit
    case option(String)

    /// Whether a tap on it is all there is to say to `question`: of several options more may follow.
    fileprivate func answers(_ question: AskQuestion) -> Bool {
        switch self {
        case .approve, .decline, .skip: true
        case .option: !question.multiSelect
        case .submit: false
        }
    }
}

/// What an answered card asks the host for.
enum DecisionReply: Equatable {
    case answers([AnsweredItem])
    /// An update card approved: the update starts (`PendingDecisionBatch.updateRequest`).
    case startUpdate(String)
}

/// What stands at the bottom of a card, under what there is to read and choose.
enum DecisionBar: Equatable {
    /// Decline and Approve: either is the answer.
    case approval
    /// The options are the answer. Skip, quietly.
    case skip
    /// Own words are written: they go alone from here, or with the option that is tapped.
    case send
    /// Something is chosen first and sent after: Skip, and Next or Submit.
    case steps
}

/// What the person has chosen and typed on a question card so far. The conversation keeps it, so that "Later", or a look
/// at something else first, costs none of it.
struct DecisionDraft: Equatable {
    /// The card it is for (`PendingDecisionBatch.callId`).
    let callId: String
    /// The question it is at.
    private(set) var index = 0
    /// What to say of the answers when they were last sent and the host did not confirm them (`failure(of:)`).
    private(set) var notSent: String?
    /// The button whose answer is on its way: it shows that, and until the host has answered no other tap counts.
    private(set) var sending: DecisionButton?
    private var options: [String: Set<String>] = [:]
    private var approvals: [String: Bool] = [:]
    private var notes: [String: String] = [:]
    private var skipped: Set<String> = []
    /// When it last went to another question.
    private var turnedAt: ContinuousClock.Instant?

    /// Another question stands where the finger was, and Submit where Next was: a second tap on the heels of the one that
    /// went there was not meant for it.
    static let turnDelay = Duration.milliseconds(500)

    init(callId: String) { self.callId = callId }

    /// Nil once the host has the answers. They may have arrived when only its answer was lost.
    static func failure(of result: CommandAckResult) -> String? {
        if case .unknown = result { return L10n.t("decision.unconfirmed") }
        return result.failure.map { L10n.t("decision.submitFailed", $0) }
    }

    /// Whether a tap counts: not while an answer is on its way, nor right after one went to another question.
    func takesTaps(at now: ContinuousClock.Instant = .now) -> Bool {
        sending == nil && turnedAt.map { now - $0 >= Self.turnDelay } ?? true
    }

    /// Previous and Next.
    mutating func go(to index: Int, of batch: PendingDecisionBatch, at now: ContinuousClock.Instant = .now) {
        guard takesTaps(at: now), batch.questions.indices.contains(index) else { return }
        (self.index, turnedAt) = (index, now)
    }

    /// A tap on `button`. Returns what to send if it completes the answer, which is then on its way (`settle`). One that
    /// answers a question before the last moves on to the next.
    mutating func press(
        _ button: DecisionButton, on question: AskQuestion, of batch: PendingDecisionBatch,
        at now: ContinuousClock.Instant = .now
    ) -> DecisionReply? {
        guard takesTaps(at: now) else { return nil }
        let isLast: Bool
        switch button {
        case .approve, .decline:
            approve(button == .approve, question)
            isLast = batch.isAnsweredByOneTap
        case .option(let id):
            choose(id, in: question)
            isLast = batch.isAnsweredByOneTap
        case .skip:
            skip(question)
            isLast = question == batch.questions.last
        case .submit:
            // Own words alone: not with the option of a tap that did not go.
            if batch.isAnsweredByOneTap { options[question.id] = nil }
            isLast = true
        }
        if isLast, let reply = reply(to: batch) {
            (sending, notSent) = (button, nil)
            return reply
        }
        if button.answers(question), let here = batch.questions.firstIndex(of: question) {
            go(to: here + 1, of: batch, at: now)
        }
        return nil
    }

    /// The host has the answer, or `failure` says why not: what was filled in is there to send again.
    mutating func settle(_ failure: String?) { (sending, notSent) = (nil, failure) }

    /// The reason was read and the card put away.
    mutating func forgetFailure() { notSent = nil }

    func bar(for question: AskQuestion, of batch: PendingDecisionBatch) -> DecisionBar {
        guard batch.isAnsweredByOneTap else { return .steps }
        if question.kind == .approval { return .approval }
        return Self.trimmed(note(on: question)).isEmpty ? .skip : .send
    }

    /// Nil until every question has its answer.
    func reply(to batch: PendingDecisionBatch) -> DecisionReply? {
        let pairs = batch.questions.compactMap { question in
            answer(to: question).map { (question: question, answer: $0) }
        }
        guard pairs.count == batch.questions.count else { return nil }
        if let request = batch.updateRequest, pairs.contains(where: { $0.answer == .approve }) {
            return .startUpdate(request)
        }
        let items = DecisionParser.buildAnswerItems(pairs: pairs)
        return items.isEmpty ? nil : .answers(items)
    }

    func isSkipped(_ question: AskQuestion) -> Bool { skipped.contains(question.id) }
    func approval(of question: AskQuestion) -> Bool? { approvals[question.id] }
    func note(on question: AskQuestion) -> String { notes[question.id] ?? "" }
    func isChosen(_ option: String, in question: AskQuestion) -> Bool { options[question.id]?.contains(option) == true }

    /// One of several can be taken back; the only one is replaced by another.
    mutating func choose(_ option: String, in question: AskQuestion) {
        skipped.remove(question.id)
        guard question.multiSelect else {
            options[question.id] = [option]
            return
        }
        options[question.id, default: []].formSymmetricDifference([option])
    }

    mutating func approve(_ approved: Bool, _ question: AskQuestion) {
        skipped.remove(question.id)
        approvals[question.id] = approved
    }

    mutating func write(_ note: String, on question: AskQuestion) {
        notes[question.id] = note
        if !Self.trimmed(note).isEmpty { skipped.remove(question.id) }
    }

    mutating func skip(_ question: AskQuestion) {
        options[question.id] = nil
        approvals[question.id] = nil
        notes[question.id] = nil
        skipped.insert(question.id)
    }

    /// Nil while there is none.
    func answer(to question: AskQuestion) -> AskDecisionAnswer? {
        if isSkipped(question) { return .skip }
        if question.kind == .approval {
            return approval(of: question).map { $0 ? .approve : .decline }
        }
        let note = Self.trimmed(self.note(on: question))
        // In the order they are shown.
        let chosen = question.options.map(\.id).filter { isChosen($0, in: question) }
        guard !chosen.isEmpty || !note.isEmpty else { return nil }
        let text = note.isEmpty ? nil : note
        return question.multiSelect ? .choice(options: chosen, text: text) : .choice(option: chosen.first, text: text)
    }

    private static func trimmed(_ text: String) -> String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
}
