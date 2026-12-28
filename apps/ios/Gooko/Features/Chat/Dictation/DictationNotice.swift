import AVFoundation
import SwiftUI
import UIKit

/// Over the composer: why dictation does not listen, or a name to write right from now on.
struct DictationNotice: View {
    let dictation: Dictation
    let onSave: @MainActor (DictationCorrection) async throws -> Void

    @State private var isSaving = false
    @Environment(\.openURL) private var openURL

    var body: some View {
        switch dictation.notice {
        case nil:
            EmptyView()
        case .microphoneOff:
            ComposerNotice(systemImage: "mic.slash", text: L10n.t("dictation.accessOff"), onClose: close) {
                PillButton(title: L10n.t("attach.openSettings")) {
                    if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
                }
            }
        case .problem(let text):
            ComposerNotice(systemImage: "exclamationmark.circle.fill", text: text, onClose: close, actions: {})
        case .offer(let correction):
            ComposerNotice(
                systemImage: "mic", tint: .secondary,
                text: L10n.t("dictation.offer", correction.heard, correction.meant), onClose: close
            ) {
                PillButton(title: L10n.t("common.add"), busy: isSaving) { save(correction) }
            }
        }
    }

    private func close() { dictation.notice = nil }

    private func save(_ correction: DictationCorrection) {
        isSaving = true
        Task {
            defer { isSaving = false }
            do {
                try await onSave(correction)
                if dictation.notice == .offer(correction) { close() }
            } catch {
                if let text = error.textUnlessCancelled { dictation.notice = .problem(text) }
            }
        }
    }
}

/// Ends dictation when the person writes by hand, another sound takes the microphone, or the composer goes away.
struct DictationUpkeep: ViewModifier {
    let dictation: Dictation
    let text: String
    @Environment(\.scenePhase) private var scenePhase

    func body(content: Content) -> some View {
        content
            .onChange(of: text) { _, now in dictation.textChanged(to: now) }
            // Not `inactive`: the question whether Gooko may use the microphone makes it that.
            .onChange(of: scenePhase) { _, now in if now == .background { dictation.stop() } }
            .onDisappear { dictation.cancel() }
            .task {
                for await _ in NotificationCenter.default.notifications(
                    named: AVAudioSession.interruptionNotification)
                {
                    dictation.stop()
                }
            }
            .task {
                for await _ in NotificationCenter.default.notifications(named: .AVAudioEngineConfigurationChange) {
                    await dictation.audioChanged()
                }
            }
    }
}
