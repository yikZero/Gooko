import Foundation

extension ChatRow {
    /// Everything in the row that is shown as Markdown.
    var markdownTexts: [String] {
        switch kind {
        case .assistant(let segments, _, _, _, _, _, _, let triggers):
            segments.flatMap { segment -> [String] in
                switch segment {
                case .text(_, let markdown): [markdown]
                case .process(_, let steps):
                    steps.compactMap { if case .narration(_, let text) = $0 { text } else { nil } }
                }
            } + triggers.map(\.body)
        case .runResultCards(let cards, let rest, _): cards.map(\.reply) + (rest.map { [$0.body] } ?? [])
        case .trigger(let trigger): [trigger.body]
        case .routineResult(_, let body), .notice(_, _, let body, _, _, _), .compaction(let body, _): [body]
        case .user(let text, _, _, _, _): [text]
        case .thinking: []
        }
    }

    /// The tasks it links to.
    var linkedTaskIds: [String] { markdownTexts.flatMap(GookoURI.taskIds) }
}
