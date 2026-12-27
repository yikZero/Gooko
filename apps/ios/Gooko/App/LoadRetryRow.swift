import SwiftUI

/// In a list, in place of what did not load: says so, and a tap asks again.
struct LoadRetryRow: View {
    let onRetry: () -> Void

    var body: some View {
        Button(action: onRetry) {
            HStack(spacing: 8) {
                Text(L10n.t("common.loadFailed")).foregroundStyle(.secondary)
                Text(L10n.t("common.retry"))
            }
            .font(GookoFont.secondary)
            .frame(maxWidth: .infinity, minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.pressable)
    }
}
