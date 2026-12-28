import SwiftUI

/// Merging a task's pull request, a page behind its details: how, whether the branch on GitHub goes with it, and the
/// button that does it.
struct SessionMergeView: View {
    let appState: AppState
    let conversationId: String
    let onMerged: () async -> Void
    @Environment(\.dismiss) private var dismiss

    @State private var method = Method.squash
    @State private var deletesBranch = true
    @State private var isMerging = false
    @State private var errorText: String?

    /// GitHub's ways to merge, by its names for them.
    enum Method: String, CaseIterable {
        case squash, merge, rebase

        var title: String {
            switch self {
            case .squash: L10n.t("session.detail.method.squash")
            case .merge: L10n.t("session.detail.method.merge")
            case .rebase: L10n.t("session.detail.method.rebase")
            }
        }
    }

    var body: some View {
        GookoForm {
            Section {
                Picker(L10n.t("session.detail.merge"), selection: $method) {
                    ForEach(Method.allCases, id: \.self) { Text($0.title).font(GookoFont.body) }
                }
                .pickerStyle(.inline)
                .labelsHidden()
            }
            Section {
                Toggle(L10n.t("session.detail.deleteBranch"), isOn: $deletesBranch).font(GookoFont.body)
                if let errorText {
                    Text(errorText).font(GookoFont.meta).foregroundStyle(.primary)
                }
            }
        }
        .disabled(isMerging)
        .navigationTitle(L10n.t("session.detail.merge"))
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(isMerging)
        .interactiveDismissDisabled(isMerging)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                if isMerging {
                    ProgressView().controlSize(.small)
                } else {
                    ConfirmButton(title: L10n.t("session.detail.mergeConfirm")) { Task { await merge() } }
                        .disabled(appState.connectionStatus != .connected)
                }
            }
        }
    }

    private func merge() async {
        isMerging = true
        errorText = nil
        do {
            _ = try await appState.request(
                method: .sessionsPrMerge,
                params: [
                    "id": .string(conversationId),
                    "method": .string(method.rawValue),
                    "deleteBranch": .bool(deletesBranch),
                ],
                timeout: .seconds(60)
            )
            isMerging = false
            dismiss()
            await onMerged()
        } catch {
            isMerging = false
            errorText = error.textUnlessCancelled
        }
    }
}
