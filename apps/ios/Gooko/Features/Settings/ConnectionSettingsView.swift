import SwiftUI

/// Settings: the computer first, with everything about the connection behind it (`ComputerSettingsView`), then what Gooko
/// does by itself, how this app looks, and what belongs to the person.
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
            computerSection
            workSection
            displaySection
            accountSection
        }
        .navigationTitle(L10n.t("settings.title"))
        .navigationBarTitleDisplayMode(.inline)
    }

    // MARK: - Sections

    private var computerSection: some View {
        Section {
            NavigationLink {
                ComputerSettingsView(appState: appState)
            } label: {
                HStack(alignment: .center, spacing: 12) {
                    RowIcon(systemImage: "desktopcomputer")

                    VStack(alignment: .leading, spacing: 3) {
                        Text(Self.computerName(appState))
                            .font(GookoFont.bodyMedium)
                            .foregroundStyle(.primary)
                            .lineLimit(1)
                            .truncationMode(.middle)

                        HStack(spacing: 6) {
                            StatusDot(color: statusColor)
                            Text(appState.connectionStatus.displayLabel)
                                .foregroundStyle(appState.connectionStatus.alert?.ink ?? .secondary)
                        }
                        .font(GookoFont.secondary)
                        .lineLimit(1)
                    }
                }
                .frame(minHeight: 44)
            }
        }
    }

    private var workSection: some View {
        Section {
            NavigationLink {
                NotificationSettingsView(appState: appState)
            } label: {
                SettingsRowLabel(title: L10n.t("notify.title"), systemImage: "bell")
            }

            NavigationLink {
                AutomaticSettingsView(appState: appState)
            } label: {
                SettingsRowLabel(title: L10n.t("automatic.title"), systemImage: "checkmark.rectangle.portrait")
            }

            NavigationLink {
                RoutinesView(appState: appState)
            } label: {
                SettingsRowLabel(title: L10n.t("routines.title"), systemImage: "clock")
            }

            NavigationLink {
                DictationSettingsView(appState: appState)
            } label: {
                SettingsRowLabel(title: L10n.t("dictation.title"), systemImage: "mic")
            }

            if let midTurn = appState.selfInfo?.midTurn {
                Picker(selection: Binding(get: { midTurn }, set: { setMidTurn($0, from: midTurn) })) {
                    Text(L10n.t("settings.midTurnSteer")).tag("steer")
                    Text(L10n.t("composer.queueButton")).tag("follow_up")
                } label: {
                    SettingsRowLabel(
                        title: L10n.t("settings.midTurn"), systemImage: "bubble.left.and.text.bubble.right")
                }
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

    private var displaySection: some View {
        Section {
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
                SettingsRowLabel(title: L10n.t("settings.appearance"), systemImage: "sun.max")
            }

            Picker(selection: $language.setting) {
                ForEach(AppLanguageSetting.allCases) { option in
                    Text(option.displayName).tag(option)
                }
            } label: {
                SettingsRowLabel(title: L10n.t("settings.language"), systemImage: "globe")
            }
        }
    }

    private var accountSection: some View {
        Section {
            NavigationLink {
                DevicesSettingsView(appState: appState)
            } label: {
                LabeledContent {
                    if !appState.onlineDevices.isEmpty {
                        Text(L10n.plural("devices.onlineCount", count: appState.onlineDevices.count))
                            .font(GookoFont.secondaryDigits)
                            .foregroundStyle(.secondary)
                    }
                } label: {
                    SettingsRowLabel(title: L10n.t("devices.title"), systemImage: "laptopcomputer.and.iphone")
                }
            }

            NavigationLink {
                SecretsSettingsView(appState: appState)
            } label: {
                SettingsRowLabel(title: L10n.t("settings.secrets"), systemImage: "key")
            }

            NavigationLink {
                DataExportView(appState: appState)
            } label: {
                SettingsRowLabel(title: L10n.t("export.title"), systemImage: "square.and.arrow.up")
            }
        }
    }

    // MARK: - Helpers

    static func computerName(_ appState: AppState) -> String {
        appState.hostInfo.map { friendlyDeviceName($0.name) } ?? L10n.t("settings.hostFallback")
    }

    private var statusColor: Color {
        appState.connectionStatus == .connected
            ? Color(uiColor: Palette.ok) : appState.connectionStatus.alert?.color ?? .secondary
    }

    static func platformSymbol(_ platform: DevicePlatform) -> String {
        switch platform {
        case .ios: "iphone"
        case .macos: "laptopcomputer"
        case .android: "smartphone"
        case .windows, .linux: "desktopcomputer"
        case .web: "globe"
        case .unknown: "display"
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
