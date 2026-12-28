import Foundation

extension TaskRef {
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

extension ChatHistoryController {
    /// The one way from a message to another conversation: a mention, a task's name, a result's card. The home screen's
    /// navigation goes there, so that Back returns here.
    func openConversation(_ id: String) {
        if id != viewModel.id { appState.pendingMentionConversationId = id }
    }
}
