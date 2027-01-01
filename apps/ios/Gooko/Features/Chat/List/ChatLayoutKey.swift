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
    /// `ChatImageSizes.version` for rows showing images (a newly learned size can change their box).
    let imageVersion: Int
    let ownerTodo: String?
    let quickReplies: DockNext?
    let decisionAnswers: [AnsweredItem]
    let isLatestTurn: Bool
    let settled: Bool
    let endsInSteps: Bool
    let pendingNote: String?
    let said: [String]
    let livePart: ChatRow.LivePart?
    let staysOpen: Bool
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

    /// Whether this row's head counts how long the turn has been at work.
    var isLiveWorking: Bool {
        switch kind {
        case .assistant(let segments, _, _, _, let streaming, _, _, let triggers):
            guard livePart.map({ $0 == .goesOnBelow }) ?? streaming else { return false }
            return !triggers.isEmpty || segments.contains { if case .process = $0 { true } else { false } }
        case .thinking:
            return id == "live-thinking"
        default:
            return false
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
        case .thinking: return []
        case .assistant(let segments, _, let stop, _, _, _, _, let triggers):
            let hasError: Bool = if case .error = stop { true } else { false }
            var keys: [String] = hasError ? ["err:\(id)"] : []
            if !triggers.isEmpty, !segments.contains(where: { if case .process = $0 { true } else { false } }) {
                keys.append("proc:triggers:\(id)")
            }
            for segment in segments {
                if case .process(let segmentId, _) = segment { keys.append("proc:\(segmentId)") }
            }
            return keys
        }
    }

    func elapsedSeconds(nowMs: Double, startedAt: Double?) -> Int? {
        guard isLiveWorking, let startedAt else { return nil }
        let delta = Int((nowMs - startedAt) / 1000)
        return delta >= 1 && delta < 86_400 ? delta : nil
    }
}

/// One wake-up for the whole list, once per second while an active turn is counting elapsed time (`处理中 12 秒` /
/// `Working 12s`).
@MainActor
final class ChatElapsedWake {
    private var task: Task<Void, Never>?
    private var at: Double?

    func schedule(_ rows: [ChatRow], liveStartedAt: Double? = nil, wake: @escaping @MainActor () -> Void) {
        let now = Date().timeIntervalSince1970 * 1000
        let isLive = rows.contains(where: \.isLiveWorking)
        guard let next = isLive ? Self.nextElapsedTick(now: now, startedAt: liveStartedAt) : nil else {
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

    /// When the live count next shows a new second. A start a little ahead of this device's clock (the host's clock runs
    /// ahead of the phone's) counts from its first second, not never: nothing else may update the list while it waits.
    nonisolated static func nextElapsedTick(now: Double, startedAt: Double?) -> Double? {
        guard let start = startedAt, now - start < 86_400_000 else { return nil }
        guard now >= start else { return start + 1000 }
        return start + (floor((now - start) / 1000) + 1) * 1000
    }
}
