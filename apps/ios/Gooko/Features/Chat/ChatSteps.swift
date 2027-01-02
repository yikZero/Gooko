import Foundation

/// A step of a turn as its sheet shows it.
enum ChatStep: Equatable, Identifiable {
    case tool(ChatToolRow)
    /// A thought by itself, or the one that is being thought.
    case thought(id: String, text: String, durationMs: Int?)
    /// The memory was organized: what was carried forward.
    case organized(id: String, summary: String)

    /// The same from when it began on.
    var id: String {
        switch self {
        case .tool(let tool): tool.id
        case .thought(let id, _, _), .organized(let id, _): id
        }
    }

    init?(_ step: ProcessStep, names: StepNames, images: [AssistantToolImage]) {
        switch step {
        case .thinking(let id, let text, let ms): self = .thought(id: id, text: text, durationMs: ms)
        case .organized(let id, let summary): self = .organized(id: id, summary: summary)
        case .tool:
            guard let tool = ChatToolRow(step, names: names, images: images) else { return nil }
            self = .tool(tool)
        }
    }

    /// Whether a tap has more to show than the line itself. A memory that was organized may have kept nothing to read.
    var hasDetail: Bool {
        switch self {
        case .tool(let tool): tool.hasDetail
        case .thought: true
        case .organized(_, let summary): !summary.isEmpty
        }
    }
}

/// What a line of a turn opens: one step, or the list of those that came of one thing said.
enum ChatStepsRef: Sendable, Hashable {
    case step(String)
    /// By the row and what its group goes by there (`WorkGroup.key`).
    case group(row: String, key: String)
    /// A thought by the id it has from its first letter on: also once it is told with the step it led to.
    case thought(String)

    /// Nil where there is nothing to open.
    static func steps(_ steps: [ProcessStep], of group: WorkGroup, row: String, images: [AssistantToolImage])
        -> ChatStepsRef?
    {
        guard steps.contains(where: { ChatStep($0, names: StepNames(), images: images)?.hasDetail == true }) else {
            return nil
        }
        return steps.count == 1 ? .step(steps[0].id) : .group(row: row, key: group.key)
    }
}

/// The steps in an open sheet. The list tells it of every change, so what still runs goes on in the sheet; steps that
/// are no longer in the list (an older part was let go) stay as they were.
@MainActor
@Observable
final class ChatStepsModel: Identifiable {
    let ref: ChatStepsRef
    private(set) var steps: [ChatStep]
    /// All that were in it: the page of one stays while it is open, also when the list has the step no more.
    private var seen: [String: ChatStep]
    /// What those that run have printed by now, by the step's id.
    private var outputs: [String: String]

    init?(_ ref: ChatStepsRef, rows: [ChatRow], names: StepNames, live: LiveTurn? = nil) {
        guard let steps = Self.find(ref, in: rows, names: names), !steps.isEmpty else { return nil }
        self.ref = ref
        self.steps = steps
        seen = Dictionary(steps.map { ($0.id, $0) }, uniquingKeysWith: { $1 })
        outputs = Self.outputs(of: steps, live)
    }

    var isList: Bool { if case .group = ref { true } else { false } }

    func step(_ id: String) -> ChatStep? { seen[id] }

    func output(of step: String) -> String? { outputs[step] }

    func follow(_ rows: [ChatRow], names: StepNames, live: LiveTurn? = nil) {
        if let next = Self.find(ref, in: rows, names: names), !next.isEmpty, next != steps {
            steps = next
            seen.merge(next.map { ($0.id, $0) }) { $1 }
        }
        // After the steps, for what one that is new has printed already.
        let printed = Self.outputs(of: Array(seen.values), live)
        if printed != outputs { outputs = printed }
    }

    private static func outputs(of steps: [ChatStep], _ live: LiveTurn?) -> [String: String] {
        guard let live else { return [:] }
        return Dictionary(
            steps.compactMap { step in live.steps[step.id]?.tail.map { (step.id, $0) } }, uniquingKeysWith: { $1 })
    }

    private static func find(_ ref: ChatStepsRef, in rows: [ChatRow], names: StepNames) -> [ChatStep]? {
        // From the newest: what is tapped is mostly the turn going on.
        for row in rows.reversed() {
            guard case .assistant(let segments, let images, _, _, _, _, _, _) = row.kind else { continue }
            if case .group(let id, let key) = ref {
                guard row.id == id || row.absorbedIds.contains(id) else { continue }
                return row.groups.first { $0.key == key }?.steps
                    .compactMap { ChatStep($0, names: names, images: images) }
            }
            for case .process(_, let steps) in segments {
                for step in steps {
                    switch (ref, step) {
                    case (.step(step.id), _), (.thought(step.id), .thinking):
                        return ChatStep(step, names: names, images: images).map { [$0] }
                    case (.thought(let id), .tool(_, _, _, _, _, _, let detail?)):
                        guard let thought = detail.thoughts.first(where: { $0.id == id }) else { continue }
                        return [.thought(id: id, text: thought.text, durationMs: thought.durationMs)]
                    default: continue
                    }
                }
            }
        }
        return nil
    }
}
