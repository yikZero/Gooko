import SwiftUI

/// Over the composer: why something did not go through, until it is sent again or put away.
struct ChatSendErrorRow: View {
    let message: String
    /// Set while the composer holds the message it is about.
    let onRetry: (() -> Void)?
    let onDismiss: () -> Void

    var body: some View {
        ComposerNotice(
            systemImage: "exclamationmark.circle.fill", text: message, onClose: onDismiss,
            actions: {
                if let onRetry {
                    PillButton(title: L10n.t("common.retry"), systemImage: "arrow.clockwise", action: onRetry)
                }
            })
    }
}
