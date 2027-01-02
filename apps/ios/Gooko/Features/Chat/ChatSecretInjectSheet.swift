import SwiftUI

/// Sheet for owner-initiated secret injection from a conversation's `+` menu, or adding/updating a permanent
/// host Keychain secret from Settings. Plaintext is never persisted in client drafts or chat logs.
struct ChatSecretInjectSheet: View {
    @Bindable var appState: AppState
    let conversationId: String?
    let lockName: Bool
    let onComplete: ((SecretsSnapshot) -> Void)?

    @Environment(\.dismiss) private var dismiss

    @State private var name: String
    @State private var value = ""
    @State private var label: String
    @State private var scope: SecretScope
    @State private var busy = false
    @State private var authorizingName: String?
    @State private var errorMessage: String?
    @State private var snapshot: SecretsSnapshot?
    @State private var loadingSnapshot = true
    /// Save was pressed: what is still empty says so.
    @State private var asked = false
    @FocusState private var isNameFocused: Bool
    @FocusState private var isValueFocused: Bool

    init(
        appState: AppState,
        conversationId: String?,
        initialName: String = "",
        initialLabel: String = "",
        lockName: Bool = false,
        onComplete: ((SecretsSnapshot) -> Void)? = nil
    ) {
        self.appState = appState
        self.conversationId = conversationId
        self.lockName = lockName
        self.onComplete = onComplete
        _name = State(initialValue: initialName)
        _label = State(initialValue: initialLabel)
        _scope = State(initialValue: conversationId == nil ? .permanent : .session)
    }

    private var normalizedName: String {
        name.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var isValidName: Bool {
        normalizedName.range(of: #"^[A-Za-z_][A-Za-z0-9_]{1,63}$"#, options: .regularExpression) != nil
    }

    private var isValueMissing: Bool { value.allSatisfy(\.isWhitespace) }

    private var navigationTitle: String {
        if conversationId != nil { return L10n.t("secrets.inject.title") }
        return lockName ? L10n.t("secrets.inject.updateTitle") : L10n.t("secrets.inject.addTitle")
    }

    var body: some View {
        NavigationStack {
            GookoForm {
                if let conversationId, let permanent = snapshot?.permanent, !permanent.isEmpty {
                    Section {
                        ForEach(permanent) { item in
                            let alreadyAuthorized = snapshot?.authorizedForConversation?.contains(item.name) == true
                            HStack(spacing: 10) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(item.name)
                                        .font(GookoFont.bodyMonoMedium)
                                        .foregroundStyle(.primary)
                                        .lineLimit(1)
                                    if let itemLabel = item.label, !itemLabel.isEmpty {
                                        Text(itemLabel)
                                            .font(GookoFont.secondary)
                                            .foregroundStyle(.muted)
                                            .lineLimit(1)
                                    }
                                }
                                Spacer(minLength: 8)
                                if alreadyAuthorized {
                                    Label(L10n.t("secrets.inject.authorized"), icon: .checkCircle2Fill)
                                        .font(GookoFont.secondaryMedium)
                                        .foregroundStyle(.muted)
                                } else {
                                    PillButton(
                                        title: L10n.t("secrets.inject.authorizeSession"),
                                        busy: authorizingName == item.name
                                    ) {
                                        Task { await authorizeExisting(item.name, conversationId: conversationId) }
                                    }
                                    .disabled(busy || (authorizingName != nil && authorizingName != item.name))
                                }
                            }
                        }
                    } header: {
                        gookoSectionHeader(L10n.t("secrets.inject.savedSection"))
                    }
                } else if conversationId != nil && snapshot == nil && loadingSnapshot {
                    Section {
                        LoadingRow()
                    }
                } else if conversationId != nil && snapshot == nil {
                    Section {
                        LoadRetryRow { Task { await loadSaved() } }
                    }
                }

                Section {
                    TextField(L10n.t("secrets.inject.namePlaceholder"), text: $name)
                        .font(GookoFont.bodyMono)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .focused($isNameFocused)
                        .disabled(lockName || busy)
                        .missing(
                            asked && normalizedName.isEmpty ? L10n.t("secrets.nameRequired") : nil,
                            focus: $isNameFocused
                        )
                        .sheetField()

                    SecretValueField(
                        placeholder: L10n.t("secrets.inject.valuePlaceholder"), text: $value, focus: $isValueFocused,
                        missing: asked && isValueMissing ? L10n.t("secrets.valueRequired") : nil
                    )
                    .disabled(busy)
                    .sheetField()

                    TextField(L10n.t("secrets.inject.labelPlaceholder"), text: $label)
                        .font(GookoFont.body)
                        .disabled(busy)
                        .sheetField()
                } header: {
                    gookoSectionHeader(
                        conversationId != nil
                            ? L10n.t("secrets.inject.newSection") : L10n.t("secrets.inject.infoSection")
                    )
                } footer: {
                    if !name.isEmpty && !isValidName {
                        ProblemText(L10n.t("secrets.inject.nameRule"))
                    } else {
                        HintText(L10n.t("secrets.inject.securityNote"))
                    }
                }

                if conversationId != nil {
                    Section {
                        Picker(L10n.t("secrets.card.scope"), selection: $scope) {
                            ForEach(SecretScope.allCases) { option in
                                Text(option.displayLabel).tag(option)
                            }
                        }
                        .pickerStyle(.segmented)
                        .disabled(busy)
                        .sheetBlockRow()
                    } header: {
                        gookoSectionHeader(L10n.t("secrets.inject.lifetimeSection"))
                    }
                }

                if let errorMessage {
                    Section {
                        ProblemText(errorMessage)
                    }
                }
            }
            .navigationTitle(navigationTitle)
            .navigationBarTitleDisplayMode(.inline)
            .sheetClose(busy: busy || authorizingName != nil, refused: errorMessage != nil) {
                value = ""
                dismiss()
            }
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    ConfirmButton(
                        title: conversationId != nil ? L10n.t("secrets.inject.action") : L10n.t("common.save"),
                        busy: busy
                    ) {
                        Task { await submitNewSecret() }
                    }
                    .disabled(authorizingName != nil)
                }
            }
            .loads(appState, isLoaded: snapshot != nil) { await loadSaved() }
            .onDisappear {
                value = ""
            }
        }
    }

    /// The saved secrets this conversation may be given.
    private func loadSaved() async {
        guard let conversationId else { return }
        loadingSnapshot = true
        defer { loadingSnapshot = false }
        do {
            snapshot = try await appState.listSecrets(conversation: conversationId)
        } catch {
            // `snapshot` stays nil: the retry row says so.
        }
    }

    private func authorizeExisting(_ secretName: String, conversationId: String) async {
        authorizingName = secretName
        errorMessage = nil
        defer { authorizingName = nil }
        do {
            let updated = try await appState.submitSecret(
                conversation: conversationId,
                name: secretName,
                useExisting: true,
                scope: .permanent
            )
            onComplete?(updated)
            value = ""
            dismiss()
        } catch {
            errorMessage = error.textUnlessCancelled
        }
    }

    private func submitNewSecret() async {
        guard !busy, authorizingName == nil else { return }
        // A name that will not do says why under the fields already.
        guard isValidName, !isValueMissing else {
            asked = true
            if isValidName { isValueFocused = true } else { isNameFocused = true }
            return
        }
        let secretName = normalizedName
        let secretValue = value
        let trimmedLabel = label.trimmingCharacters(in: .whitespacesAndNewlines)
        busy = true
        errorMessage = nil
        defer { busy = false }
        do {
            let updated = try await appState.submitSecret(
                conversation: conversationId,
                name: secretName,
                value: secretValue,
                scope: conversationId == nil ? .permanent : scope,
                label: lockName ? trimmedLabel : (trimmedLabel.isEmpty ? nil : trimmedLabel)
            )
            onComplete?(updated)
            value = ""
            dismiss()
        } catch {
            errorMessage = error.textUnlessCancelled
        }
    }
}
