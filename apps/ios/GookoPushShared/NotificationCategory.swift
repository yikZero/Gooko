/// The category of a notification about a conversation, which the notification service extension sets and the app
/// registers with its actions.
enum NotificationCategory {
    static let conversation = "conversation"
    static let reply = "reply"
}

/// The inbox, where a notification names a conversation: one about several tasks at once opens the list of them
/// (`INBOX_ID` in src/shared/conversation-ids.ts).
enum InboxNotice {
    static let id = "@inbox"
}
