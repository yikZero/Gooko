import CoreText
import Foundation

// Timeline rhythm and system-trigger linking for `ChatRow` (mirrors Desktop `rhythm.ts` and `triggerLinking.ts`).
extension ChatRow {
    /// What the turn after it takes into its head, if the server says that it does: a trigger, or results handed back.
    static func wakeUp(_ item: DisplayItem) -> SystemTriggerItem? {
        switch item {
        case .trigger(_, let trigger): trigger.absorbable ? trigger : nil
        case .runResultCards(_, _, let closed?, _, _): closed.absorbable ? closed : nil
        default: nil
        }
    }

    /// Folds the system triggers the server says a turn absorbs into the immediately following assistant turn.
    static func linkSystemTriggers(_ items: [DisplayItem]) -> (
        absorbedIndices: Set<Int>,
        triggersByAssistantIndex: [Int: [SystemTriggerItem]]
    ) {
        var absorbed = Set<Int>()
        var byAssistant: [Int: [SystemTriggerItem]] = [:]
        var i = 0
        while i < items.count {
            guard let trig = wakeUp(items[i]) else {
                i += 1
                continue
            }
            var run: [(Int, SystemTriggerItem)] = [(i, trig)]
            var j = i + 1
            while j < items.count, let nextTrig = wakeUp(items[j]) {
                run.append((j, nextTrig))
                j += 1
            }
            if j < items.count, case .assistant = items[j] {
                byAssistant[j] = run.map(\.1)
                for (idx, _) in run { absorbed.insert(idx) }
            }
            i = j
        }
        return (absorbed, byAssistant)
    }

    static func isExpandedRunCardItem(_ item: DisplayItem) -> Bool {
        if case .runResultCards(_, let cards, _, _, _) = item {
            return cards.contains(where: \.isExpanded)
        }
        return false
    }

    /// Between a turn and the message that opens the next.
    static let turnGap: CGFloat = 32
    /// From a person's message to its reply, less than between turns: the two belong together.
    static let replyGap: CGFloat = 24

    /// Turn-aware rhythm (iOS HIG spatial grid): generous separation between turns, comfortable cushion below user bubbles.
    static func gapAbove(_ current: DisplayItem, previous: DisplayItem) -> CGFloat {
        let prevIsLine: Bool = {
            switch previous {
            case .notice, .compaction, .trigger: return true
            case .runResultCards: return !isExpandedRunCardItem(previous)
            default: return false
            }
        }()
        let currIsLine: Bool = {
            switch current {
            case .notice, .compaction, .trigger: return true
            case .runResultCards: return !isExpandedRunCardItem(current)
            default: return false
            }
        }()
        if case .routineResult = previous {
            if case .user = current { return turnGap }
            return 20
        }
        if case .routineResult = current { return 20 }
        if prevIsLine && currIsLine { return 4 }
        if prevIsLine {
            if case .user = current { return turnGap }
            return 6
        }
        // A reply ends here, whatever follows: one that a background job set off ran into it, a paragraph's room away.
        if case .assistant = previous { return turnGap }
        if currIsLine { return 20 }
        switch (previous, current) {
        case (.runResultCards, .user): return turnGap
        case (.runResultCards, _), (_, .runResultCards): return 20
        case (.user, .assistant): return replyGap
        case (.user, .user): return 10
        default: return 10
        }
    }
}
