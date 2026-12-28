import Foundation

/// What the person has chosen and typed on a question card so far. The conversation keeps it, so that "Later", or a look
/// at something else first, costs none of it.
struct DecisionDraft: Equatable {
    /// The card it is for (`PendingDecisionBatch.callId`).
    let callId: String
    /// The question it was left at.
    var index = 0
    /// What to say of the answers when they were last sent and the host did not confirm them (`failure(of:)`).
    var notSent: String?
    private var options: [String: Set<String>] = [:]
    private var approvals: [String: Bool] = [:]
    private var notes: [String: String] = [:]
    private var skipped: Set<String> = []

    init(callId: String) { self.callId = callId }

    /// Nil once the host has the answers. They may have arrived when only its answer was lost.
    static func failure(of result: CommandAckResult) -> String? {
        if case .unknown = result { return L10n.t("decision.unconfirmed") }
        return result.failure.map { L10n.t("decision.submitFailed", $0) }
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
