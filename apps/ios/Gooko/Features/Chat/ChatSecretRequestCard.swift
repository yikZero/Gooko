import SwiftUI

/// Docked out-of-band credential card shown above the composer when the AI invokes `request_secret`.
/// Secret plaintext stays in local SwiftUI `@State` only and is cleared immediately on submit/cancel.
struct ChatSecretRequestCard: View {
    @Bindable var appState: AppState
    let request: PendingSecretRequest

    @State private var value = ""
    @State private var keep: Bool
    @State private var overwriteMode: Bool
    @State private var busy = false
    @State private var errorMessage: String?
    /// The owner's own tick: also allow the routine the assistant named to use this secret (Keychain storage only).
    @State private var allowRoutine = false

    init(appState: AppState, request: PendingSecretRequest) {
        self.appState = appState
        self.request = request
        _keep = State(initialValue: request.suggestedScope == .permanent)
        _overwriteMode = State(initialValue: request.replace == true)
    }

    private var showExistingAuth: Bool {
        request.existsInKeychain && !overwriteMode
    }

    private var canSubmitValue: Bool {
        !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !busy
            && appState.connectionStatus == .connected
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                headerRow

                if let reason = request.reason, !reason.isEmpty {
                    Text(reason)
                        .font(GookoFont.secondary)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }

            if showExistingAuth {
                savedSlot
            } else {
                valueSlot
            }

            if let errorMessage {
                ProblemText(errorMessage)
            }

            footRow
        }
        .padding(14)
        .glassEffect(.regular, in: RoundedRectangle(cornerRadius: Radius.large, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: Radius.large, style: .continuous)
                .strokeBorder(Color.primary.opacity(0.08), lineWidth: 0.5)
        )
        .padding(.horizontal, PageMetrics.margin)
    }

    private var headerRow: some View {
        HStack(spacing: 8) {
            Text(request.label.flatMap { $0.isEmpty ? nil : $0 } ?? request.name)
                .font(GookoFont.bodySemibold)
                .foregroundStyle(.primary)
                .lineLimit(1)

            Spacer(minLength: 4)

            if let more = request.more, more > 0 {
                Text(L10n.t("secrets.card.moreWaiting", more))
                    .font(GookoFont.badgeDigits)
                    .foregroundStyle(.secondary)
                    .fixedSize()
            }

            Button {
                Task { await cancelRequest() }
            } label: {
                Image(icon: .crossLarge)
                    .font(GookoFont.badgeSemibold)
                    .foregroundStyle(.secondary)
                    .frame(width: 24, height: 24)
                    .background(Color(.tertiarySystemFill), in: Circle())
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.pressableFading)
            .padding(-10)
            .disabled(busy)
            .accessibilityLabel(L10n.t("secrets.card.cancelA11y"))
        }
    }

    @ViewBuilder
    private var routineToggle: some View {
        if let routine = request.routine {
            tick(L10n.t("secrets.card.allowRoutine", routine.name), $allowRoutine)
        }
    }

    private func tick(_ label: String, _ on: Binding<Bool>) -> some View {
        Button {
            on.wrappedValue.toggle()
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(icon: on.wrappedValue ? .squareCheckFill : .formSquare)
                    .font(GookoFont.bodyMedium)
                    .foregroundStyle(on.wrappedValue ? .primary : .secondary)
                Text(label)
                    .font(GookoFont.secondary)
                    .foregroundStyle(.primary)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.pressableFading)
        .disabled(busy)
        .accessibilityAddTraits(on.wrappedValue ? .isSelected : [])
    }

    /// The saved secret, where the field for another would be. Its name is whole, however long: the title is the
    /// assistant's own words, and this is what is allowed.
    private var savedSlot: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(L10n.t("secrets.card.saved"))
                .font(GookoFont.secondary)
                .foregroundStyle(.secondary)
                .fixedSize()
            Text(request.name)
                .font(GookoFont.secondaryMono)
                .foregroundStyle(.primary)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            swapButton(L10n.t("secrets.card.enterNew"), overwrites: true)
        }
        .padding(.vertical, 8)
        .cardSlot()
    }

    private var valueSlot: some View {
        HStack(spacing: 12) {
            SecretValueField(placeholder: L10n.t("secrets.card.valuePlaceholder"), text: $value, onGlass: true)
                .submitLabel(.done)
                .onSubmit {
                    if canSubmitValue {
                        Task { await submitNewValue() }
                    }
                }
            if request.existsInKeychain, request.replace != true {
                swapButton(L10n.t("secrets.card.useSaved"), overwrites: false)
            }
        }
        .cardSlot()
    }

    /// From the saved secret to another value, or back.
    private func swapButton(_ title: String, overwrites: Bool) -> some View {
        Button {
            value = ""
            errorMessage = nil
            overwriteMode = overwrites
        } label: {
            Text(title)
                .font(GookoFont.secondaryMedium)
                .foregroundStyle(.secondary)
                .fixedSize()
                .padding(.vertical, 14)
                .contentShape(Rectangle())
        }
        .buttonStyle(.pressableFading)
        .padding(.vertical, -14)
        .disabled(busy)
    }

    /// What it is allowed for, and beside it the button.
    private var footRow: some View {
        HStack(alignment: .bottom, spacing: 12) {
            VStack(alignment: .leading, spacing: 10) {
                if !showExistingAuth {
                    tick(
                        request.existsInKeychain
                            ? L10n.t("secrets.card.updateSaved", request.name) : L10n.t("secrets.card.keep"), $keep)
                }
                if showExistingAuth || keep {
                    routineToggle
                }
            }
            .padding(.bottom, 5)

            Spacer(minLength: 0)

            PillButton(title: L10n.t("secrets.card.authorize"), look: .ink, busy: busy) {
                Task { await showExistingAuth ? authorizeExisting() : submitNewValue() }
            }
            .disabled(!busy && !(showExistingAuth ? appState.connectionStatus == .connected : canSubmitValue))
        }
    }

    private func authorizeExisting() async {
        busy = true
        errorMessage = nil
        defer { busy = false }
        do {
            _ = try await appState.submitSecret(
                conversation: request.conversationId,
                requestId: request.id,
                name: request.name,
                useExisting: true,
                scope: .permanent,
                label: request.label,
                notifyAgent: true,
                routine: allowRoutine ? request.routine?.id : nil
            )
            value = ""
        } catch {
            errorMessage = error.textUnlessCancelled
        }
    }

    private func submitNewValue() async {
        let secret = value
        guard !secret.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        busy = true
        errorMessage = nil
        defer { busy = false }
        do {
            _ = try await appState.submitSecret(
                conversation: request.conversationId,
                requestId: request.id,
                name: request.name,
                value: secret,
                scope: keep ? .permanent : request.suggestedScope == .hour ? .hour : .session,
                label: request.label,
                notifyAgent: true,
                routine: allowRoutine && keep ? request.routine?.id : nil
            )
            value = ""
        } catch {
            errorMessage = error.textUnlessCancelled
        }
    }

    private func cancelRequest() async {
        busy = true
        value = ""
        errorMessage = nil
        defer { busy = false }
        do {
            try await appState.cancelSecretRequest(
                conversation: request.conversationId,
                requestId: request.id,
                notifyAgent: true
            )
        } catch {
            errorMessage = error.textUnlessCancelled
        }
    }
}

extension View {
    /// The one box of the card, of the same height with a saved secret in it or a field.
    fileprivate func cardSlot() -> some View {
        padding(.horizontal, 12)
            .frame(minHeight: 40)
            .background(
                Color(.tertiarySystemFill), in: RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
    }
}
