import SwiftUI

/// Over the composer: why something did not go through, until it is sent again or put away.
struct ChatSendErrorRow: View {
    let message: String
    /// Set while the composer holds the message it is about.
    let onRetry: (() -> Void)?
    let onDismiss: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "exclamationmark.circle.fill")
                .font(GookoFont.secondary)
                .foregroundStyle(AlertTone.waiting.color)
            Text(message)
                .font(GookoFont.meta)
                .foregroundStyle(.primary)
                .padding(.vertical, 10)
            Spacer(minLength: 0)
            if let onRetry {
                Button(action: onRetry) {
                    HStack(spacing: 4) {
                        Image(systemName: "arrow.clockwise")
                            .font(GookoFont.badgeSemibold)
                        Text(L10n.t("common.retry"))
                            .font(GookoFont.badgeSemibold)
                    }
                    .foregroundStyle(.primary)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(Color(.tertiarySystemFill), in: Capsule())
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            Button(action: onDismiss) {
                Image(systemName: "xmark")
                    .font(GookoFont.badgeMedium)
                    .foregroundStyle(.secondary)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(L10n.t("common.close"))
        }
        .padding(.leading, 14)
        .glassEffect(.regular, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
}
