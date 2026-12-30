import SwiftUI

/// Settings: what this phone is connected to, first the computer (`ComputerSettingsView`); what the assistants do by
/// themselves and may use; how the person talks to them; how this app looks and calls; and their data.
public struct ConnectionSettingsView: View {
    @Bindable var appState: AppState
    @State private var language = AppLanguage.shared
    @AppStorage(AppAppearance.defaultsKey) private var appearance = AppAppearance.system.rawValue
    @State private var midTurnError: String?

    public init(appState: AppState) {
        self.appState = appState
    }

    public var body: some View {
        GookoForm {
            connectionSection
            assistantSection
            messageSection
            appSection
            dataSection
        }
        .navigationTitle(L10n.t("settings.title"))
        .navigationBarTitleDisplayMode(.inline)
    }

    // MARK: - Sections

    private var connectionSection: some View {
        Section {
            NavigationLink {
                ComputerSettingsView(appState: appState)
            } label: {
                HStack(alignment: .center, spacing: 12) {
                    RowIcon(icon: .imac)

                    VStack(alignment: .leading, spacing: 3) {
                        Text(Self.computerName(appState))
                            .font(GookoFont.bodyMedium)
                            .foregroundStyle(.primary)
                            .lineLimit(1)
                            .truncationMode(.middle)

                        HStack(spacing: 6) {
                            StatusDot(color: statusColor)
                            Text(appState.connectionStatus.displayLabel)
                                .foregroundStyle(appState.connectionStatus.alert?.ink ?? .muted)
                        }
                        .font(GookoFont.secondary)
                        .lineLimit(1)
                    }
                }
                .frame(minHeight: 44)
            }

            NavigationLink {
                DevicesSettingsView(appState: appState)
            } label: {
                LabeledContent {
                    if !appState.onlineDevices.isEmpty {
                        Text(L10n.plural("devices.onlineCount", count: appState.onlineDevices.count))
                            .font(GookoFont.bodyDigits)
                            .foregroundStyle(.muted)
                    }
                } label: {
                    SettingsRowLabel(title: L10n.t("devices.title"), icon: .devices)
                }
            }
        }
    }

    private var assistantSection: some View {
        Section {
            NavigationLink {
                AutomaticSettingsView(appState: appState)
            } label: {
                SettingsRowLabel(title: L10n.t("automatic.title"), icon: .noteCheck)
            }

            NavigationLink {
                RoutinesView(appState: appState)
            } label: {
                SettingsRowLabel(title: L10n.t("routines.title"), icon: .clock)
            }

            NavigationLink {
                SecretsSettingsView(appState: appState)
            } label: {
                SettingsRowLabel(title: L10n.t("settings.secrets"), icon: .key1)
            }
        }
    }

    private var messageSection: some View {
        Section {
            NavigationLink {
                DictationSettingsView(appState: appState)
            } label: {
                SettingsRowLabel(title: L10n.t("dictation.title"), icon: .microphone)
            }

            if let midTurn = appState.selfInfo?.midTurn {
                Picker(selection: Binding(get: { midTurn }, set: { setMidTurn($0, from: midTurn) })) {
                    Text(L10n.t("settings.midTurnSteer")).tag("steer")
                    Text(L10n.t("composer.queueButton")).tag("follow_up")
                } label: {
                    SettingsRowLabel(
                        title: L10n.t("settings.midTurn"), icon: .bubbleText)
                }
                .tint(.muted)
                if let midTurnError {
                    ProblemText(midTurnError)
                }
            }
        }
    }

    /// Theirs on every device: shown at once, back as it was when the host did not take it.
    private func setMidTurn(_ mode: String, from before: String) {
        appState.selfInfo?.midTurn = mode
        midTurnError = nil
        Task {
            do {
                _ = try await appState.request(method: .settingsUpdate, params: ["midTurn": .string(mode)])
            } catch {
                if appState.selfInfo?.midTurn == mode { appState.selfInfo?.midTurn = before }
                midTurnError = error.textUnlessCancelled
            }
        }
    }

    private var appSection: some View {
        Section {
            NavigationLink {
                NotificationSettingsView(appState: appState)
            } label: {
                SettingsRowLabel(title: L10n.t("notify.title"), icon: .bell)
            }

            Picker(
                selection: Binding(
                    get: { AppAppearance(rawValue: appearance) ?? .system },
                    set: { next in
                        appearance = next.rawValue
                        next.apply()
                    }
                )
            ) {
                ForEach(AppAppearance.allCases) { option in
                    Text(option.label).tag(option)
                }
            } label: {
                SettingsRowLabel(title: L10n.t("settings.appearance"), icon: .sun)
            }
            .tint(.muted)

            Picker(selection: $language.setting) {
                ForEach(AppLanguageSetting.allCases) { option in
                    Text(option.displayName).tag(option)
                }
            } label: {
                SettingsRowLabel(title: L10n.t("settings.language"), icon: .globe2)
            }
            .tint(.muted)
        }
    }

    private var dataSection: some View {
        Section {
            NavigationLink {
                DataExportView(appState: appState)
            } label: {
                SettingsRowLabel(title: L10n.t("export.title"), icon: .shareOs)
            }
        }
    }

    // MARK: - Helpers

    static func computerName(_ appState: AppState) -> String {
        appState.hostInfo.map { friendlyDeviceName($0.name) } ?? L10n.t("settings.hostFallback")
    }

    private var statusColor: Color {
        appState.connectionStatus == .connected
            ? Color(uiColor: Palette.ok) : appState.connectionStatus.alert?.color ?? .muted
    }

    static func platformSymbol(_ platform: DevicePlatform) -> AppIcon {
        switch platform {
        case .ios: .phone
        case .macos: .macbook
        case .android: .phone
        case .windows, .linux: .imac
        case .web: .globe2
        case .unknown: .studioDisplay
        }
    }

    /// Mechanical display cleanup: removes unambiguous local DNS suffixes without guessing or rewriting the
    /// user's chosen device name.
    static func friendlyDeviceName(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "" }

        let cleaned = trimmed.replacingOccurrences(
            of: #"\.(?:local|lan|home\.arpa|home|localdomain|internal)$"#,
            with: "",
            options: [.regularExpression, .caseInsensitive]
        ).trimmingCharacters(in: .whitespacesAndNewlines)

        return cleaned.isEmpty ? trimmed : cleaned
    }
}
