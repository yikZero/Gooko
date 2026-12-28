import SwiftUI

/// One line above the composer of the conversation that made a routine: the routine names Keychain secrets it is
/// not allowed to use, and the owner can allow them here (what the routine's secrets switch in Settings does).
struct ChatRoutineSecretNotice: View {
    @Bindable var appState: AppState
    let notice: RoutineSecretNotice

    @State private var busy = false
    @State private var errorMessage: String?

    var body: some View {
        ComposerNotice(
            systemImage: "key.fill",
            text: errorMessage ?? L10n.t("secrets.routineNotice", notice.name, notice.secrets.joined(separator: ", ")),
            actions: {
                PillButton(title: L10n.t("secrets.routineAllow"), look: .ink, busy: busy) {
                    Task { await allow() }
                }
                .disabled(appState.connectionStatus != .connected)
            })
    }

    private func allow() async {
        busy = true
        errorMessage = nil
        defer { busy = false }
        do {
            try await appState.allowScheduleSecrets(routine: notice.routine, names: notice.secrets)
        } catch {
            errorMessage = error.textUnlessCancelled
        }
    }
}
