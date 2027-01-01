import Foundation
import UIKit
@preconcurrency import UserNotifications

/// Replying from a notification, without opening the app. The system may start the app in the background only for this,
/// with no interface, so nothing here goes through `AppState`.
@MainActor
enum NotificationReply {
    /// Puts the reply field on notifications about a conversation, in the app's language. The phone has to be unlocked:
    /// a message to an assistant can do whatever the assistant can.
    static func offer() {
        let reply = UNTextInputNotificationAction(
            identifier: NotificationCategory.reply, title: L10n.t("push.reply"), options: [.authenticationRequired],
            icon: UNNotificationActionIcon(systemImageName: "arrowshape.turn.up.left"),
            textInputButtonTitle: L10n.t("composer.sendA11y"), textInputPlaceholder: L10n.t("push.replyPlaceholder"))
        UNUserNotificationCenter.current().setNotificationCategories([
            UNNotificationCategory(
                identifier: NotificationCategory.conversation, actions: [reply], intentIdentifiers: [])
        ])
    }

    /// Sends what was written: the answer to the card the notification asks, else a message. What the server refused goes
    /// in that chat's input box. What it did not answer may have arrived: the app asks again under the same key, as for a
    /// message of its own (`Outbox`). A notification says which.
    static func deliver(_ written: String, to conversationId: String, answering question: PushQuestion?) async {
        let trimmed = written.trimmingCharacters(in: .whitespacesAndNewlines)
        let text = question?.answer(written: trimmed) ?? trimmed
        guard !text.isEmpty, let pairing = try? KeychainStore().load() else { return }
        let message = OutgoingMessage(conversation: conversationId, text: text, question: question)
        let sending = Task {
            await ReplySender().send(
                text, to: conversationId, answering: question, over: pairing, key: message.key)
        }
        let background = ApplicationBackgroundTaskController()
        let time = background.beginTask(name: AppIdentity.name("notification-reply")) { sending.cancel() }
        defer { background.endTask(time) }

        switch await sending.value {
        case .sent(let badge):
            // In front, the app shows what its own connection is told.
            if let badge, UIApplication.shared.applicationState != .active {
                try? await UNUserNotificationCenter.current().setBadgeCount(badge)
            }
            if let assistant = SharedAssistants.load()?.assistants.first(where: { $0.id == conversationId }) {
                AssistantDonation.donate(assistant)
            }
        case .notSent(let reason):
            // Paired with another computer meanwhile, or none: it is not for that one.
            guard (try? KeychainStore().load())?.fp == pairing.fp else { return }
            if reason == nil { Outbox.shared.leave(message) } else { keep(text, for: conversationId) }
            await tellNotSent(conversationId, reason: reason)
        }
    }

    private static func keep(_ text: String, for conversationId: String) {
        let inbox = ShareInbox.shared
        guard let parcel = try? inbox.newParcel() else { return }
        do { try inbox.commit(parcel, to: conversationId, text: text) } catch { return parcel.discard() }
        // Otherwise it is taken when the app comes to the front.
        if UIApplication.shared.applicationState == .active { SystemEntry.shared.route = .shared }
    }

    private static func tellNotSent(_ conversationId: String, reason: String?) async {
        let content = UNMutableNotificationContent()
        content.title = L10n.t(reason == nil ? "push.replyUnconfirmed" : "push.replyNotSent")
        // Refused for good (the question was answered elsewhere): the same again would not help.
        content.body =
            if let reason { "\(reason)\n\(L10n.t("push.replyKept"))" } else { L10n.t("push.replyUnconfirmedHint") }
        content.userInfo = ["conversationId": conversationId]
        content.sound = .default
        try? await UNUserNotificationCenter.current().add(
            UNNotificationRequest(identifier: "reply-not-sent:\(conversationId)", content: content, trigger: nil))
    }
}
