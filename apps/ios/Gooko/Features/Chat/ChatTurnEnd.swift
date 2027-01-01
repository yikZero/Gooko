import SwiftUI

extension SensoryFeedback {
    /// What is felt as a turn on screen ends, by what the conversation then ends with: `.success` only for an answer that
    /// is whole. Nothing after a Stop pressed here, which was felt as it was pressed, for a turn stopped from elsewhere,
    /// nor with a card that `asks`, which is felt itself.
    static func turnEnded(_ last: DisplayItem?, stoppedHere: Bool, asks: Bool) -> SensoryFeedback? {
        guard !stoppedHere, !asks, case .assistant(_, _, _, let stop, _, _, _, _, _, let facts) = last else {
            return nil
        }
        switch stop {
        case .error, .length, .aborted(leakedToolCall: .some): return .error
        case .aborted: return nil
        case nil: return facts.isCut ? .error : .success
        }
    }
}

extension ConversationViewModel {
    /// What is felt now that the turn has ended. Nothing while an older part of the conversation shows: how it ended is not
    /// in there.
    func feedbackAtEnd() -> SensoryFeedback? {
        guard !showsOlderPart else { return nil }
        let asks = pendingSecretRequest != nil || pendingDecisions.map { !$0.inTurn } ?? false
        return .turnEnded(displayItems.last, stoppedHere: wasStoppedHere, asks: asks)
    }
}
