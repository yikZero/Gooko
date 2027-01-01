import Foundation
import UIKit

/// Everything a row's layout depends on: a row is laid out again only when its key changes.
struct ChatLayoutKey: Sendable, Equatable {
    let id: String
    let kind: ChatRow.Kind
    let expanded: [String]
    let width: CGFloat
    let isDark: Bool
    let highContrast: Bool
    let bubbleTone: ChatBubbleTone
    let contentSizeCategory: UIContentSizeCategory
    /// Goes up when the size of an image in the row is learned, which can change its box; 0 without images.
    let imageVersion: Int
    let ownerTodo: String?
    let quickReplies: DockNext?
    let decisionAnswers: [AnsweredItem]
    let isLatestTurn: Bool
    let isLive: Bool
    let work: TurnAtWork?
    let fold: FoldedTurn?
    let isCut: Bool
    let cards: [AnsweredCard]
    let pendingNote: String?
    let said: [String]
    /// The names its tool rows say for ids (`ChatRow.refNames`): a title learned later words only those rows again.
    let names: [String]
    /// The tasks its text names (`ChatRowLayout.taskIds`), nil for one the app does not have: known once it is laid out.
    var tasks: [TaskRef?]
    /// Assistants whose `@Name` shows as a chip (the list arrives after the first rows).
    let mentions: [MentionTarget]
    let language: ResolvedLanguage
    /// Whole elapsed seconds for an active live row (`nil` for all settled rows so only the active row ticks).
    let elapsedSec: Int?

    func showing(_ tasks: [TaskRef?]) -> ChatLayoutKey {
        var key = self
        key.tasks = tasks
        return key
    }
}

extension ChatRowLayout {
    func tasks(_ refs: [String: TaskRef]) -> [TaskRef?] { taskIds.map { refs[$0] } }
}

extension ChatRow {
    /// What its tool rows, receipts or run result cards say for the ids they were given, in order: the name the app
    /// knows, or the id.
    func refNames(_ names: StepNames) -> [String] {
        switch kind {
        case .assistant(let segments, _, _, _, _, _, _, let triggers):
            var shown = triggers.flatMap(\.cards).map { names.session[$0.conversationId] ?? "" }
            for case .process(_, let steps) in segments {
                for case .tool(_, _, _, _, _, _, let detail?) in steps where detail.label.ref != nil {
                    shown.append(detail.label.shownTarget(names, upTo: .max))
                }
            }
            // A receipt says a changed project by its name too.
            for receipt in TurnReceipts.of(segments) {
                if let name = receipt.shownProject(names) { shown.append(name) }
            }
            return shown
        case .runResultCards(let cards, _, _, _):
            return cards.map { names.session[$0.conversationId] ?? "" }
        default:
            return []
        }
    }

    /// The person's own words that led to an assistant's message, folded into the line over it.
    static func saidKey(_ id: String) -> String { "said:\(id)" }

    /// Keys of the parts of this row that can be expanded (see `ChatHistoryController.expanded`).
    var expansionKeys: [String] {
        switch kind {
        case .user: return ["user:\(id)"] + (said.isEmpty ? [] : [Self.saidKey(id)])
        case .notice: return ["notice:\(id)"]
        case .trigger: return ["notice:\(id)"]
        case .runResultCards(_, let closed, let rest, _):
            return (closed == nil ? [] : ["notice:\(id)"]) + (rest == nil ? [] : ["notice:\(id):rest"])
        case .compaction: return ["compaction:\(id)"]
        case .routineResult: return []
        case .organizing: return []
        case .assistant(_, _, let stop, _, _, _, _, _):
            let hasError: Bool = if case .error = stop { true } else { false }
            return (hasError ? ["err:\(id)"] : []) + [Self.turnKey(id)]
        }
    }
}

/// One wake-up for the whole list: when the turn at work has been at it for another second ("处理中 12 秒"), or says by itself
/// what it does now.
@MainActor
final class ChatElapsedWake {
    private var task: Task<Void, Never>?
    private var at: Double?

    /// `now`: the time on the server, which the rows are told by.
    func schedule(_ rows: [ChatRow], now: Double, wake: @escaping @MainActor () -> Void) {
        guard let next = rows.compactMap({ $0.work?.nextChange(after: now) }).min() else {
            task?.cancel()
            task = nil
            at = nil
            return
        }
        guard at != next else { return }
        task?.cancel()
        at = next
        task = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(max(50, Int((next - now).rounded(.up)))))
            guard let self, !Task.isCancelled else { return }
            self.at = nil
            wake()
        }
    }
}
