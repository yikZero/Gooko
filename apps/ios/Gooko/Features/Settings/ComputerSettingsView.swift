import SwiftUI

/// The computer Gooko runs on, and all there is to the connection to it: how it is reached, reconnecting, its addresses,
/// the log and pairing again.
struct ComputerSettingsView: View {
    @Bindable var appState: AppState
    @State private var proxyURL: String?
    @State private var proxyLoaded = false
    @State private var showRepairConfirm = false
    @State private var reconnectHapticTick = 0

    var body: some View {
        let isConnected = appState.connectionStatus == .connected
        GookoForm {
            Section {
                ValueRow(
                    title: L10n.t("settings.connection.status"), value: appState.connectionStatus.displayLabel,
                    color: appState.connectionStatus.alert?.ink)
                if isConnected, let kind = appState.activeRouteKind {
                    ValueRow(
                        title: L10n.t("settings.connection.route"),
                        value: appState.rttMs.map { L10n.t("settings.connection.routeSpeed", kind.displayName, $0) }
                            ?? kind.displayName)
                }
                if let user = appState.selfInfo?.user {
                    ValueRow(title: L10n.t("settings.signedInAs"), value: user.name)
                }
                if !appState.connectionStatus.isTerminalError {
                    Button(L10n.t("settings.reconnect")) {
                        reconnectHapticTick += 1
                        appState.reconnectNow()
                    }
                    .font(GookoFont.body)
                }
            }

            Section {
                NavigationLink {
                    CandidateURLsView(appState: appState)
                } label: {
                    RowText(title: L10n.t("settings.candidateUrls"))
                }
                NavigationLink {
                    DiagnosticsLogView(logs: appState.diagnosticsLog)
                } label: {
                    RowText(title: L10n.t("settings.diagnosticsLogs"))
                }
                if proxyLoaded {
                    ValueRow(title: L10n.t("settings.httpProxy"), value: proxyURL ?? L10n.t("settings.httpProxyDirect"))
                }
            }

            Section {
                Button(L10n.t("settings.repair.button"), role: .destructive) {
                    showRepairConfirm = true
                }
                .font(GookoFont.body)
                .confirmationDialog(
                    L10n.t("settings.repair.confirmTitle"), isPresented: $showRepairConfirm, titleVisibility: .visible
                ) {
                    Button(L10n.t("settings.repair.confirmAction"), role: .destructive) {
                        Task { await appState.forceRepair() }
                    }
                    Button(L10n.t("common.cancel"), role: .cancel) {}
                } message: {
                    Text(L10n.t("settings.repair.footer"))
                }
            }
        }
        .navigationTitle(ConnectionSettingsView.computerName(appState))
        .navigationBarTitleDisplayMode(.inline)
        .sensoryFeedback(.impact(flexibility: .soft), trigger: reconnectHapticTick)
        .loads(appState, isLoaded: proxyLoaded) {
            guard let snapshot = try? await appState.request(method: .settingsGet) else { return }
            proxyURL = snapshot["httpProxy"]?.stringValue
            proxyLoaded = true
        }
    }
}

private struct CandidateURLsView: View {
    @Bindable var appState: AppState
    @State private var newURLText = ""
    @State private var urlError: String?

    var body: some View {
        GookoForm {
            if let pairing = appState.pairing {
                Section {
                    ForEach(pairing.urls, id: \.self) { url in
                        HStack(spacing: 10) {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(url)
                                    .font(GookoFont.secondaryMono)
                                    .foregroundStyle(.primary)
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                                Text(PairingLinkParser.routeKind(for: url).displayName)
                                    .font(GookoFont.secondary)
                                    .foregroundStyle(.secondary)
                            }
                            Spacer()
                            if url == appState.activeURL {
                                Image(icon: .checkmark1)
                                    .font(GookoFont.bodyMedium)
                                    .foregroundStyle(.primary)
                            }
                        }
                        .padding(.vertical, 1)
                        .accessibilityElement(children: .combine)
                        .accessibilityAddTraits(url == appState.activeURL ? .isSelected : [])
                    }
                    .onDelete { offsets in
                        for index in offsets {
                            appState.removeCandidateURL(pairing.urls[index])
                        }
                    }
                } header: {
                    gookoSectionHeader(L10n.t("settings.urls.current"))
                }

                Section {
                    HStack(spacing: 8) {
                        TextField("wss://100.x.y.z:4801", text: $newURLText)
                            .font(GookoFont.secondaryMono)
                            .keyboardType(.URL)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                        Button(L10n.t("common.add")) {
                            urlError = appState.addCandidateURL(newURLText)
                            if urlError == nil { newURLText = "" }
                        }
                        .font(GookoFont.body)
                        .disabled(newURLText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                    .sheetField()
                    if let urlError {
                        ProblemText(urlError)
                    }
                } header: {
                    gookoSectionHeader(L10n.t("settings.urls.addSection"))
                }

                Section {
                    Text(TLSFingerprint.shortDisplay(pairing.fp))
                        .font(GookoFont.secondaryMono)
                        .foregroundStyle(.secondary)
                        .textSelection(.enabled)
                } header: {
                    gookoSectionHeader(L10n.t("settings.fingerprint"))
                }
            }
        }
        .navigationTitle(L10n.t("settings.candidateUrls"))
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct DiagnosticsLogView: View {
    let logs: [ConnectionLogEntry]

    var body: some View {
        GookoForm {
            if logs.isEmpty {
                ContentUnavailableView(L10n.t("settings.logs.empty"), icon: .fileText)
            } else {
                ForEach(logs.reversed()) { entry in
                    HStack(alignment: .top, spacing: 10) {
                        Text(entry.timestamp.formatted(date: .omitted, time: .standard))
                            .font(GookoFont.metaDigits)
                            .foregroundStyle(.secondary)
                            .fixedSize()
                        Text(entry.message)
                            .font(GookoFont.secondary)
                            .foregroundStyle(.primary)
                    }
                    .padding(.vertical, 1)
                }
            }
        }
        .navigationTitle(L10n.t("settings.diagnosticsLogs"))
        .navigationBarTitleDisplayMode(.inline)
    }
}
