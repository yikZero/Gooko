import Foundation

/// A step of a turn as its sheet shows it: a call, or a thought that led to no call.
enum ChatStep: Equatable, Identifiable {
    case tool(ChatToolRow)
    case thought(id: String, text: String)

    /// The same while the call runs in the draft and once it is stored.
    var id: String {
        switch self {
        case .tool(let tool): ChatStepsRef.key(callId: tool.id)
        case .thought(let id, _): "t:\(id)"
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

    static func thought(_ text: String) -> ChatStepsRef { ChatStepsRef(key: "t:\(text)", isGroup: false) }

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

    init?(_ ref: ChatStepsRef, rows: [ChatRow], names: StepNames) {
        guard let steps = Self.find(ref, in: rows, names: names)?.line else { return nil }
        self.ref = ref
        self.steps = steps
    }

    func follow(_ rows: [ChatRow], names: StepNames) {
        // A thought is done once it has a line to tap.
        guard !ref.key.hasPrefix("t:"), let found = Self.find(ref, in: rows, names: names) else { return }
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

    /// The steps of the line, and every call around it as it now is.
    private static func find(
        _ ref: ChatStepsRef, in rows: [ChatRow], names: StepNames
    ) -> (line: [ChatStep], turn: () -> [ChatStep])? {
        // From the newest: what is tapped is mostly the turn going on.
        for row in rows.reversed() {
            guard case .assistant(let segments, _, _, _, let streaming, _, _, _) = row.kind else { continue }
            for (index, segment) in segments.enumerated() {
                guard case .process(_, let steps) = segment, holds(ref, steps) else { continue }
                let isAtWork = streaming && index == segments.count - 1
                // A lookup that was tapped while it ran is in no line once it worked.
                let lines = [false, true].lazy.flatMap {
                    ChatProcessRow.rows(steps, streaming: isAtWork, names: names, lookups: $0)
                }
                for line in lines {
                    switch line {
                    case .narration: continue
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
                                ChatProcessRow.rows(steps, streaming: isAtWork, names: names, lookups: true).flatMap {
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
            if case .tool(let id, _, _, _, _, _, _) = step { ChatStepsRef.key(callId: id) == ref.key } else { false }
        }
    }
}
