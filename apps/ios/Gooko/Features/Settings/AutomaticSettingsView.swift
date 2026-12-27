import SwiftUI

/// Settings → Automatic features: what Gooko does without being asked, each to turn off for oneself.
struct AutomaticSettingsView: View {
    @Bindable var appState: AppState
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var model = HostSettingsModel<AutomaticSettings>()
    @State private var loaded = false
    @State private var problem = ScreenProblem()

    private var isConnected: Bool { appState.connectionStatus == .connected }

    var body: some View {
        List {
            if let errorText = problem.text {
                Section {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(errorText)
                            .font(GookoFont.meta)
                            .foregroundStyle(.primary)
                        Button(L10n.t("common.retry")) { Task { await askAgain() } }
                            .font(GookoFont.metaMedium)
                    }
                }
            }

            if loaded {
                Section {
                    rows(AutomaticSettings.Feature.memory)
                } header: {
                    settingsSectionHeader(L10n.t("automatic.memory"))
                }
                Section {
                    rows(AutomaticSettings.Feature.tasks)
                } header: {
                    settingsSectionHeader(L10n.t("automatic.tasks"))
                }
            } else if problem.text == nil {
                Section {
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        Text(L10n.t("common.loading"))
                            .font(GookoFont.secondary)
                            .foregroundStyle(.secondary)
                    }
                    .frame(minHeight: 24)
                }
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle(L10n.t("automatic.title"))
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await askAgain() }
        .loads(appState, isLoaded: loaded) { await reload() }
    }

    /// Only those the host knows.
    private func rows(_ features: [AutomaticSettings.Feature]) -> some View {
        ForEach(features.filter { model.shown.isOn[$0] != nil }, id: \.self) { feature in
            Toggle(
                isOn: Binding(
                    get: { model.shown.isOn[feature] == true },
                    set: { save(.init(feature: feature, isOn: $0)) }
                )
            ) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(feature.title)
                        .font(GookoFont.body)
                        .foregroundStyle(.primary)
                    if let hint = feature.hint {
                        Text(hint)
                            .font(GookoFont.meta)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .frame(minHeight: 24)
            }
            .disabled(!isConnected)
        }
    }

    private func save(_ change: AutomaticSettings.Change) {
        let animate: @MainActor (() -> Void) -> Void = { [reduceMotion] updates in
            if reduceMotion { updates() } else { withAnimation(.snappy(duration: 0.22), updates) }
        }
        let task = model.save(change, animate: animate) { try await appState.request(method: $0, params: $1) }
        problem.startOver()
        // Stays until the next change: one saved right after must not hide why this one went back.
        Task { problem.changeFailed(await task.value?.textUnlessCancelled) }
    }

    private func askAgain() async {
        problem.startOver()
        await reload()
    }

    private func reload() async {
        do {
            if try await model.load({ try await appState.request(method: $0, params: $1) }) != nil {
                loaded = true
                problem.loaded()
            }
        } catch {
            problem.loadFailed(error)
        }
    }
}

extension AutomaticSettings.Feature {
    fileprivate var title: String {
        switch self {
        case .memoryCapture: L10n.t("automatic.memoryCapture")
        case .memoryRecall: L10n.t("automatic.memoryRecall")
        case .memoryDream: L10n.t("automatic.memoryDream")
        case .suggestions: L10n.t("automatic.suggestions")
        case .settleCheck: L10n.t("automatic.settleCheck")
        case .autoFollowPrs: L10n.t("automatic.autoFollowPrs")
        }
    }

    /// Only what the name leaves out: what still happens when it is off, or what it costs or does in the person's name.
    fileprivate var hint: String? {
        switch self {
        case .memoryCapture: L10n.t("automatic.memoryCaptureHint")
        case .memoryRecall, .memoryDream: nil
        case .suggestions: L10n.t("automatic.suggestionsHint")
        case .settleCheck: L10n.t("automatic.settleCheckHint")
        case .autoFollowPrs: L10n.t("automatic.autoFollowPrsHint")
        }
    }
}
