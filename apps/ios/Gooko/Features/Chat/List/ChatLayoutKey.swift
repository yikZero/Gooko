import Foundation
import UIKit

/// Everything a row's layout depends on: a row is laid out again only when its key changes.
struct ChatLayoutKey: Sendable, Equatable {
    let id: String
    let kind: ChatRow.Kind
    let expanded: [String]
    let collapsed: [String]
    /// Running tools showing their output line: changes once, a second after a tool starts.
    let tails: [String]
    let width: CGFloat
    let isDark: Bool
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
    let answered: Bool
    let pendingNote: String?
    let said: [String]
    let indicatorBelow: Bool
    let staysOpen: Bool
    let lead: String?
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
        case .assistant(let segments, _, _, _, _, _, _, _):
            var shown: [String] = []
            for case .process(_, let steps) in segments {
                for case .tool(_, _, _, _, _, _, let detail?) in steps where detail.label.ref != nil {
                    shown.append(detail.label.shownTarget(names))
                }
            }
            // A receipt says a changed project by its name too.
            for receipt in TurnReceipts.of(segments) {
                if let name = receipt.shownProject(names) { shown.append(name) }
            }
            return shown
        case .runResultCards(let cards, _, _):
            return cards.map { names.session[$0.conversationId] ?? "" }
        default:
            return []
        }
    }

    /// True when this row is actively showing a live elapsed timer (a live thinking placeholder or a streaming turn
    /// whose trailing segment is a `.process` block).
    var isLiveWorking: Bool {
        switch kind {
        case .assistant(let segments, _, _, _, true, _, _, _):
            if case .process = segments.last { return true }
            return false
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
        case .runResultCards(let cards, let rest, _):
            var keys = cards.indices.map { "card:\(id):\($0)" }
            if rest != nil { keys.append("notice:\(id):rest") }
            return keys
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
                if case .process(let segmentId, let steps) = segment {
                    keys.append("proc:\(segmentId)")
                    for step in steps {
                        switch step {
                        case .tool(let toolId, _, _, _, _, _, _): keys += ["tool:\(toolId)", "tool:in:\(toolId)"]
                        case .thinking(let thinkId, _): keys.append("thought:\(thinkId)")
                        case .narration: break
                        }
                    }
                }
            }
            return keys
        }
    }

    /// Key of the trailing `.process` segment that opens automatically (while streaming, on the latest stopped/cut turn,
    /// or on one that stays as it was), so toggling can collapse it into `collapsed` and `adoptDraftExpansion` can prune stale overrides.
    var autoOpenProcessKey: String? {
        guard case .assistant(let segments, _, let stop, _, let streaming, _, _, _) = kind,
            case .process(let segId, let steps) = segments.last,
            !steps.isEmpty
        else { return nil }
        let isAborted: Bool = if case .aborted = stop { true } else { false }
        let isCut = MessageParser.isCut(segments: segments, stop: stop, streaming: streaming)
        guard streaming || staysOpen || (isLatestTurn && (isAborted || isCut)) else { return nil }
        return "proc:\(segId)"
    }

    func elapsedSeconds(nowMs: Double, startedAt: Double?) -> Int? {
        guard isLiveWorking, let startedAt else { return nil }
        let delta = Int((nowMs - startedAt) / 1000)
        return delta >= 1 && delta < 86_400 ? delta : nil
    }
}

/// One wake-up for the whole list: fires when a running tool reaches the 1s output threshold OR once per second
/// while an active turn is counting elapsed time (`处理中 12 秒` / `Working 12s`).
@MainActor
final class ProcessTailWake {
    private var task: Task<Void, Never>?
    private var at: Double?

    func schedule(_ rows: [ChatRow], liveStartedAt: Double? = nil, wake: @escaping @MainActor () -> Void) {
        let now = Date().timeIntervalSince1970 * 1000
        let tailNext = rows.compactMap { ProcessLive.nextTailAt(now: now, steps: $0.liveSteps) }.min()
        let hasLiveRow = rows.contains(where: \.isLiveWorking)
        let elapsedNext = hasLiveRow ? Self.nextElapsedTick(now: now, startedAt: liveStartedAt) : nil
        let next = [tailNext, elapsedNext].compactMap { $0 }.min()
        guard let next else {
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
