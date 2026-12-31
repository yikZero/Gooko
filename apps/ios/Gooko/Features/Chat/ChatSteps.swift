import Foundation

/// A step of a turn as its sheet shows it: a call, or a thought that led to no call.
enum ChatStep: Equatable, Identifiable {
    case tool(ChatToolRow)
    case thought(id: String, text: String)
    /// The memory was organized: what was carried forward.
    case organized(id: String, summary: String)

    /// The same while the call runs in the draft and once it is stored.
    var id: String {
        switch self {
        case .tool(let tool): ChatStepsRef.key(callId: tool.id)
        case .thought(let id, _): "t:\(id)"
        case .organized(let id, _): "k:\(id)"
        }
    }
}

/// Which line of a turn's timeline was tapped, by its first step.
struct ChatStepsRef: Sendable, Hashable {
    /// `key(callId:)` of a call, or the thought's own words: its id is another once the turn is stored.
    let key: String
    /// The line stands for several calls: the sheet lists them. One call goes straight to its details.
    let isGroup: Bool

    static func calls(_ tools: [ChatToolRow]) -> ChatStepsRef? {
        // Not by a lookup: it is left out once it worked.
        (tools.first { $0.detail?.label.minor != true } ?? tools.first)
            .map { ChatStepsRef(key: key(callId: $0.id), isGroup: tools.count > 1) }
    }

    static func organized(_ id: String) -> ChatStepsRef { ChatStepsRef(key: "k:\(id)", isGroup: false) }

    static func thought(_ text: String) -> ChatStepsRef { ChatStepsRef(key: "t:\(text)", isGroup: false) }

    /// What is being thought: its words grow while they are read, so it does not go by them.
    static let liveThought = ChatStepsRef(key: "live", isGroup: false)

    /// A running call of the draft goes by `draft-tool-<callId>`.
    static func key(callId: String) -> String {
        let draft = "draft-tool-"
        return "c:" + (callId.hasPrefix(draft) ? String(callId.dropFirst(draft.count)) : callId)
    }
}

/// The steps in an open sheet. The list tells it of every change, so what still runs goes on in the sheet; steps that
/// are no longer in the list (an older part was let go) stay as they were.
@MainActor
@Observable
final class ChatStepsModel: Identifiable {
    let ref: ChatStepsRef
    private(set) var steps: [ChatStep]

    /// Which thought `.liveThought` was opened on.
    private var place: ThoughtPlace?

    init?(_ ref: ChatStepsRef, rows: [ChatRow], names: StepNames) {
        if ref == .liveThought {
            guard let place = ThoughtPlace(ofLiveIn: rows), let text = place.text(in: rows) else { return nil }
            self.ref = ref
            self.place = place
            steps = [.thought(id: ref.key, text: text)]
            return
        }
        guard let steps = Self.find(ref, in: rows, names: names)?.line else { return nil }
        self.ref = ref
        self.steps = steps
    }

    func follow(_ rows: [ChatRow], names: StepNames) {
        if ref == .liveThought { return followThought(rows) }
        // A thought is done once it has a line to tap, and so is the memory.
        guard ref.key.hasPrefix("c:"), let found = Self.find(ref, in: rows, names: names) else { return }
        // A call that left the line may be the page that is open: the list only grows, in the order of the turn.
        let all = found.turn()
        let known = Set(all.map(\.id))
        let shown = Set(steps.map(\.id))
        let next =
            steps.filter { !known.contains($0.id) }
            + all.compactMap { step in
                found.line.first { $0.id == step.id } ?? (shown.contains(step.id) ? step : nil)
            }
        if next != steps { steps = next }
    }

    /// It grows while it is thought and is whole once it is over. While it is not in the list (between the draft and the
    /// stored message, or for good when the turn was tried again) it stays as it was read last.
    private func followThought(_ rows: [ChatRow]) {
        guard case .thought(let id, let shown) = steps.first, let text = place?.text(in: rows), text != shown,
            // By its bytes: what comes next may belong to its last character, as the second half of an emoji.
            text.utf8.starts(with: shown.utf8)
        else { return }
        steps = [.thought(id: id, text: text)]
    }

    /// The steps of the line, and every call around it as it now is.
    private static func find(
        _ ref: ChatStepsRef, in rows: [ChatRow], names: StepNames
    ) -> (line: [ChatStep], turn: () -> [ChatStep])? {
        // From the newest: what is tapped is mostly the turn going on.
        for row in rows.reversed() {
            guard case .assistant(let segments, let images, _, _, let streaming, _, _, _) = row.kind else { continue }
            for (index, segment) in segments.enumerated() {
                guard case .process(_, let steps) = segment, holds(ref, steps) else { continue }
                let isAtWork = streaming && index == segments.count - 1
                // A lookup that was tapped while it ran is in no line once it worked.
                let lines = [false, true].lazy.flatMap {
                    ChatProcessRow.rows(steps, images: images, streaming: isAtWork, names: names, lookups: $0)
                }
                for line in lines {
                    switch line {
                    case .narration, .doing: continue
                    case .organized(let id, let summary):
                        if ref.key == "k:\(id)" { return ([.organized(id: id, summary: summary)], { [] }) }
                    case .thinking(let id, let text):
                        if ref.key == "t:\(text)" { return ([.thought(id: id, text: text)], { [] }) }
                    case .tools(let tools):
                        guard let tapped = tools.first(where: { ChatStepsRef.key(callId: $0.id) == ref.key }) else {
                            continue
                        }
                        // One call that has since joined its neighbors' line is still the one that was asked for.
                        return (
                            (ref.isGroup ? tools : [tapped]).map(ChatStep.tool),
                            {
                                ChatProcessRow.rows(
                                    steps, images: images, streaming: isAtWork, names: names, lookups: true
                                ).flatMap {
                                    if case .tools(let tools) = $0 { tools.map(ChatStep.tool) } else { [ChatStep]() }
                                }
                            }
                        )
                    }
                }
            }
        }
        return nil
    }

    /// Asked of every turn at each word that streams in, so before their lines are made. A thought is looked for once,
    /// and its line may join several of them.
    private static func holds(_ ref: ChatStepsRef, _ steps: [ProcessStep]) -> Bool {
        if ref.key.hasPrefix("t:") { return true }
        return steps.contains { step in
            switch step {
            case .tool(let id, _, _, _, _, _, _): ChatStepsRef.key(callId: id) == ref.key
            case .organized(let id, _): ref.key == "k:\(id)"
            default: false
            }
        }
    }
}

/// Where a thought is in the conversation. Its id is another once it is stored, and one may begin as another does: what
/// stays is how many thoughts of its turn came before it.
private struct ThoughtPlace {
    /// The last row before the turn; older rows may still come before that one.
    private let after: String?
    private let index: Int

    /// Of what the turn at work ends on, when that is a thought.
    init?(ofLiveIn rows: [ChatRow]) {
        let isTurn = { (row: ChatRow) in if case .assistant = row.kind { true } else { false } }
        guard let at = rows.lastIndex(where: isTurn),
            case .assistant(let segments, _, _, _, true, _, _, _) = rows[at].kind,
            case .process(_, let steps) = segments.last, case .thinking = steps.last
        else { return nil }
        let before = rows[..<at].lastIndex { !isTurn($0) }
        after = before.map { rows[$0].id }
        index = rows[(before.map { $0 + 1 } ?? 0)...at].reduce(-1) { $0 + Self.thoughts(in: $1).count }
    }

    func text(in rows: [ChatRow]) -> String? {
        var start = rows.startIndex
        if let after {
            guard let at = rows.lastIndex(where: { $0.id == after }) else { return nil }
            start = at + 1
        }
        let thoughts = rows[start...].lazy.flatMap(Self.thoughts).dropFirst(index)
        return thoughts.first?.compactMap { if case .thinking(_, let text) = $0 { text } else { nil } }
            .joined(separator: "\n\n")
    }

    /// Pieces with nothing between them are one thought, as everywhere.
    private static func thoughts(in row: ChatRow) -> [ArraySlice<ProcessStep>] {
        guard case .assistant(let segments, _, _, _, _, _, _, _) = row.kind else { return [] }
        return segments.flatMap { segment -> [ArraySlice<ProcessStep>] in
            guard case .process(_, let steps) = segment else { return [] }
            return steps.split { if case .thinking = $0 { false } else { true } }
        }
    }
}
