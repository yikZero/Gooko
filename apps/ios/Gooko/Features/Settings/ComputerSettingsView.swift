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
        List {
            Section {
                valueRow(
                    L10n.t("settings.connection.status"), appState.connectionStatus.displayLabel,
                    color: appState.connectionStatus.alert?.ink)
                if isConnected, let kind = appState.activeRouteKind {
                    valueRow(
                        L10n.t("settings.connection.route"),
                        appState.rttMs.map { L10n.t("settings.connection.routeSpeed", kind.displayName, $0) }
                            ?? kind.displayName)
                }
                if let user = appState.selfInfo?.user {
                    valueRow(L10n.t("settings.signedInAs"), user.name)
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
                    label(L10n.t("settings.candidateUrls"))
                }
                NavigationLink {
                    DiagnosticsLogView(logs: appState.diagnosticsLog)
                } label: {
                    label(L10n.t("settings.diagnosticsLogs"))
                }
                if proxyLoaded {
                    valueRow(L10n.t("settings.httpProxy"), proxyURL ?? L10n.t("settings.httpProxyDirect"))
                }
            }

            Section {
                Button(L10n.t("settings.repair.button"), role: .destructive) {
                    showRepairConfirm = true
                }
                .font(GookoFont.body)
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle(ConnectionSettingsView.computerName(appState))
        .navigationBarTitleDisplayMode(.inline)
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
        .sensoryFeedback(.impact(flexibility: .soft), trigger: reconnectHapticTick)
        .loads(appState, isLoaded: proxyLoaded) {
            guard let snapshot = try? await appState.request(method: .settingsGet) else { return }
            proxyURL = snapshot["httpProxy"]?.stringValue
            proxyLoaded = true
        }
    }

    private func label(_ title: String) -> some View {
        Text(title)
            .font(GookoFont.body)
            .foregroundStyle(.primary)
            .frame(minHeight: 24)
    }

    private func valueRow(_ title: String, _ value: String, color: Color? = nil) -> some View {
        LabeledContent {
            Text(value)
                .font(GookoFont.secondaryDigits)
                .foregroundStyle(color ?? .secondary)
                .lineLimit(1)
                .truncationMode(.middle)
        } label: {
            label(title)
        }
    }
}

private struct CandidateURLsView: View {
    @Bindable var appState: AppState
    @State private var newURLText = ""
    @State private var urlError: String?

    var body: some View {
        List {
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
                                    .font(GookoFont.meta)
                                    .foregroundStyle(.secondary)
                            }
                            Spacer()
                            if url == appState.activeURL {
                                Image(systemName: "checkmark")
                                    .font(GookoFont.metaSemibold)
                                    .foregroundStyle(.primary)
                            }
                        }
                        .padding(.vertical, 1)
                    }
                    .onDelete { offsets in
                        for index in offsets {
                            appState.removeCandidateURL(pairing.urls[index])
                        }
                    }
                } header: {
                    settingsSectionHeader(L10n.t("settings.urls.current"))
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
                    if let urlError {
                        Text(urlError)
                            .font(GookoFont.meta)
                            .foregroundStyle(.primary)
                    }
                } header: {
                    settingsSectionHeader(L10n.t("settings.urls.addSection"))
                }

                Section {
                    Text(TLSFingerprint.shortDisplay(pairing.fp))
                        .font(GookoFont.secondaryMono)
                        .foregroundStyle(.secondary)
                        .textSelection(.enabled)
                } header: {
                    settingsSectionHeader(L10n.t("settings.fingerprint"))
                }
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle(L10n.t("settings.candidateUrls"))
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct DiagnosticsLogView: View {
    let logs: [ConnectionLogEntry]

    var body: some View {
        List {
            if logs.isEmpty {
                ContentUnavailableView(L10n.t("settings.logs.empty"), systemImage: "doc.text")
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
        .listStyle(.insetGrouped)
        .navigationTitle(L10n.t("settings.diagnosticsLogs"))
        .navigationBarTitleDisplayMode(.inline)
    }
}
