import Foundation

/// A task as a link to it (`gooko://tasks/<id>`) shows it.
struct ChatTaskRef: Sendable, Equatable {
    let title: String
    let done: Bool

    /// The tasks the app was sent: every open one, and those finished in the last days.
    static func refs(_ tasks: [TaskInfo]) -> [String: ChatTaskRef] {
        Dictionary(tasks.map { ($0.id, ChatTaskRef(title: $0.title, done: $0.isDone)) }) { first, _ in first }
    }

    /// Markdown whose links to tasks say each task's title as it is now. One to a task the app was not sent was finished a
    /// while ago if the server checked the text (src/tasks/links.ts), and keeps its words; in a text still being written
    /// it may be anyone's or none, so only the words stay.
    static func link(_ markdown: String, style: ChatMarkdown.Style) -> String {
        GookoURI.replacingTaskLinks(in: markdown) { id, words in
            guard let task = style.tasks[id] else { return style.linksChecked ? nil : words }
            return "[\(asLinkWords(task.title))](gooko://tasks/\(id))"
        }
    }

    /// `text` as the words of a Markdown link: every mark in it is only a character, also in a table's cell.
    private static func asLinkWords(_ text: String) -> String {
        text.replacing(/[\\`*_\[\]<>&!#~|$]/) { "\\\($0.output)" }
    }
}

extension ChatRow {
    /// The tasks the row's Markdown links to.
    var linkedTaskIds: [String] {
        let texts: [String] =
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
            case .user, .thinking: []
            }
        var ids: [String] = []
        for text in texts {
            _ = GookoURI.replacingTaskLinks(in: text) { id, _ in
                ids.append(id)
                return nil
            }
        }
        return ids
    }
}

extension ChatHistoryController {
    /// The one way from a message to another conversation: a mention, a task's name, a result's card. The home screen's
    /// navigation goes there, so that Back returns here.
    func openConversation(_ id: String) {
        if id != viewModel.id { appState.pendingMentionConversationId = id }
    }
}
