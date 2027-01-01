import SwiftUI

/// The names dictation heard wrong and what it writes instead: theirs on every device, added here or from the composer.
struct DictationSettingsView: View {
    @Bindable var appState: AppState
    @State private var corrections: [DictationCorrection]?
    @State private var problem = ScreenProblem()
    @State private var showAdd = false
    @State private var heard = ""
    @State private var meant = ""

    private var isConnected: Bool { appState.connectionStatus == .connected }

    var body: some View {
        GookoForm {
            if let text = problem.text {
                Section { ProblemText(text) }
            }
            Section {
                if let corrections {
                    ForEach(corrections) { correction in
                        ValueRow(title: correction.heard, value: correction.meant)
                            .accessibilityElement(children: .combine)
                            .swipeActions {
                                if isConnected {
                                    Button(L10n.t("common.delete"), role: .destructive) {
                                        change { try await appState.deleteDictationCorrection(correction) }
                                    }
                                }
                            }
                    }
                } else if problem.text == nil {
                    LoadingRow()
                }
            } header: {
                gookoSectionHeader(L10n.t("dictation.corrections"))
            } footer: {
                HintText(L10n.t("dictation.correctionsFooter"))
            }
        }
        .navigationTitle(L10n.t("dictation.title"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    (heard, meant) = ("", "")
                    showAdd = true
                } label: {
                    Image(icon: .plusLarge)
                }
                .disabled(!isConnected)
                .accessibilityLabel(L10n.t("dictation.add"))
            }
        }
        .pullToRefresh { await load() }
        .loads(appState, isLoaded: corrections != nil) { await load() }
        .alert(L10n.t("dictation.add"), isPresented: $showAdd) {
            TextField(L10n.t("dictation.heard"), text: $heard)
            TextField(L10n.t("dictation.meant"), text: $meant)
            Button(L10n.t("common.cancel"), role: .cancel) {}
            Button(L10n.t("common.add")) {
                let heard = heard.trimmingCharacters(in: .whitespaces)
                let correction = DictationCorrection(heard: heard, meant: meant)
                // One it cannot tell is theirs to decide.
                if EverydayWord.isOne(heard) == true {
                    problem.changeFailed(L10n.t("dictation.everydayWord", heard))
                } else {
                    change { try await appState.saveDictationCorrection(correction) }
                }
            }
            .disabled(heard.allSatisfy(\.isWhitespace) || meant.allSatisfy(\.isWhitespace))
        }
    }

    private func load() async {
        do {
            corrections = try await appState.dictationCorrections()
            problem.loaded()
        } catch {
            problem.loadFailed(error)
        }
    }

    private func change(_ ask: @escaping @MainActor () async throws -> [DictationCorrection]) {
        problem.startOver()
        Task {
            do {
                corrections = try await ask()
            } catch {
                problem.changeFailed(error.textUnlessCancelled)
            }
        }
    }
}
