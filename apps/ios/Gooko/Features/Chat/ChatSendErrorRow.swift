import SwiftUI

/// Over the composer: why something did not go through, until it is sent again or put away.
struct ChatSendErrorRow: View {
    let message: String
    /// Nothing went wrong: it only says what became of a message.
    var isNews = false
    /// Whether the composer holds the message it is about. Asked here: it follows every letter of the draft, which the page
    /// around this is not to.
    let canRetry: () -> Bool
    let onRetry: () -> Void
    let onDismiss: () -> Void

    var body: some View {
        ComposerNotice(
            icon: isNews ? .circleInfo : .exclamationCircleFill, tint: isNews ? .secondary : AlertTone.waiting.color,
            text: message, onClose: onDismiss,
            actions: {
                if canRetry() {
                    PillButton(title: L10n.t("common.retry"), icon: .arrowRotateClockwise, action: onRetry)
                }
            })
    }
}
