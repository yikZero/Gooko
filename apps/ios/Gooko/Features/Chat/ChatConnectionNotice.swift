import SwiftUI

/// Over the messages of a chat while the computer is not there: why, and a way to try again at once.
struct ChatConnectionNotice: View {
    let status: ConnectionStatus
    let onRetry: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            if status.isTerminalError {
                Image(icon: .exclamationTriangleFill)
                    .font(GookoFont.meta)
                    .foregroundStyle(AlertTone.unpaired.color)
            } else if status == .connecting {
                ProgressView()
                    .controlSize(.mini)
            } else {
                Image(icon: .wifiOff)
                    .font(GookoFont.badgeMedium)
                    .foregroundStyle(.secondary)
            }
            Text(status.displayLabel)
                .font(GookoFont.secondaryMedium)
                .foregroundStyle(.primary)
                .lineLimit(1)
            if !status.isTerminalError {
                PillButton(title: L10n.t("common.retry"), icon: .arrowRotateClockwise, action: onRetry)
            }
        }
        .padding(.leading, 14)
        .padding(.trailing, status.isTerminalError ? 14 : 6)
        .padding(.vertical, 6)
        .glassEffect(.regular, in: .capsule)
        .padding(.horizontal, PageMetrics.margin)
        .padding(.top, 8)
        .motionTransition(.move(edge: .top).combined(with: .opacity))
    }
}
