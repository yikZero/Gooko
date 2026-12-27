import SwiftUI

extension View {
    /// Loads what a screen shows from the host: when it appears, and again each time the connection is back or `key`
    /// changes. The connection lost, what is shown stays: only a screen with nothing to show asks then, and says why.
    /// `load` reports its own failure.
    func loads(
        _ appState: AppState, key: String? = nil, isLoaded: Bool, _ load: @escaping @MainActor () async -> Void
    ) -> some View {
        modifier(ScreenLoad(appState: appState, key: key, isLoaded: isLoaded, load: load))
    }
}

private struct ScreenLoad: ViewModifier {
    let appState: AppState
    let key: String?
    let isLoaded: Bool
    let load: @MainActor () async -> Void

    private struct Reason: Equatable {
        let key: String?
        let isConnected: Bool
    }

    func body(content: Content) -> some View {
        let isConnected = appState.connectionStatus == .connected
        content.task(id: Reason(key: key, isConnected: isConnected)) {
            if isConnected || !isLoaded { await load() }
        }
    }
}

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
