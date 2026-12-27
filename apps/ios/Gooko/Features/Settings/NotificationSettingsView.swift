import SwiftUI

private enum TestPushState: Equatable {
    case idle
    case sending
    case sent
}

/// Settings → Notifications: push to this phone, the person's quiet hours, and time-sensitive notifications from assistants.
struct NotificationSettingsView: View {
    @Bindable var appState: AppState
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var loaded = false
    @State private var model = HostSettingsModel<NotificationSettings>()
    @State private var loading = true
    @State private var requestingPermission = false
    @State private var testPushState: TestPushState = .idle
    @State private var testPushResetTask: Task<Void, Never>?
    @State private var testPushSuccessTick = 0
    @State private var problem = ScreenProblem()

    private static let clockSlots: [String] = (0..<48).map { String(format: "%02d:%02d", $0 / 2, ($0 % 2) * 30) }
    private var isConnected: Bool { appState.connectionStatus == .connected }
    private var settings: NotificationSettings { model.shown }
    private var canInteract: Bool { loaded && isConnected }
    private var canSendTestPush: Bool {
        let pm = appState.pushManager
        return canInteract && settings.push?.enabled == true
            && pm.isEntitled && pm.hostSupportsDirectForThisApp && pm.isAuthorized && pm.isActiveOnHost
    }

    private func clockOptions(including value: String) -> [String] {
        Self.clockSlots.contains(value) ? Self.clockSlots : (Self.clockSlots + [value]).sorted()
    }

    private func animateTransition(_ updates: () -> Void) {
        if reduceMotion {
            updates()
        } else {
            withAnimation(.snappy(duration: 0.22), updates)
        }
    }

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

            if !loaded && loading && problem.text == nil {
                Section {
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        Text(L10n.t("common.loading"))
                            .font(GookoFont.secondary)
                            .foregroundStyle(.secondary)
                    }
                    .frame(minHeight: 24)
                }
            } else {
                // Before the computer has said what it can send, it would read as not set up.
                if loaded || appState.pushManager.hostPush != nil { pushSection }
                // Not before they are known: they would show as off what the person has on.
                if loaded {
                    quietHoursSection
                    timeSensitiveSection
                }
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle(L10n.t("notify.title"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if canSendTestPush {
                ToolbarItem(placement: .topBarTrailing) {
                    testPushToolbarButton
                }
            }
        }
        .sensoryFeedback(.success, trigger: testPushSuccessTick)
        .refreshable { await askAgain() }
        .loads(appState, isLoaded: loaded) { await reload() }
        .onDisappear { testPushResetTask?.cancel() }
    }

    // MARK: - Sections

    private var testPushToolbarButton: some View {
        Button {
            Task { await sendTestPush() }
        } label: {
            switch testPushState {
            case .idle:
                Text(L10n.t("push.testAction"))
                    .font(GookoFont.body)
            case .sending:
                ProgressView()
                    .controlSize(.small)
            case .sent:
                Image(systemName: "checkmark")
                    .font(GookoFont.metaSemibold)
                    .foregroundStyle(.primary)
            }
        }
        .disabled(testPushState == .sending || !canSendTestPush)
        .accessibilityLabel(L10n.t("push.sendTest"))
    }

    private var pushSection: some View {
        let pm = appState.pushManager
        return Section {
            if !pm.isEntitled {
                pushStatusRow(L10n.t("push.statusNotEntitled"), systemImage: "bell.slash")
            } else if !pm.hostSupportsDirectForThisApp {
                pushStatusRow(L10n.t("push.statusHostNotReady"), systemImage: "bell.slash")
            } else if pm.authorizationStatus == .notDetermined {
                Button {
                    Task { await requestPushPermission() }
                } label: {
                    HStack {
                        SettingsRowLabel(
                            title: L10n.t("push.allowButton"),
                            systemImage: "bell.badge"
                        )
                        Spacer(minLength: 8)
                        if requestingPermission {
                            ProgressView().controlSize(.small)
                        }
                    }
                }
                .disabled(requestingPermission || !isConnected)
            } else if pm.authorizationStatus == .denied {
                pushStatusRow(L10n.t("push.statusDenied"), systemImage: "bell.slash")
                Button {
                    if let url = URL(string: UIApplication.openSettingsURLString) {
                        UIApplication.shared.open(url)
                    }
                } label: {
                    HStack {
                        SettingsRowLabel(
                            title: L10n.t("push.openSystemSettings"),
                            systemImage: "gear"
                        )
                        Spacer(minLength: 8)
                        Image(systemName: "arrow.up.forward")
                            .font(GookoFont.badgeSemibold)
                            .foregroundStyle(.tertiary)
                            .accessibilityHidden(true)
                    }
                }
            } else if let push = settings.push {
                Toggle(isOn: control({ $0.push?.enabled == true }, { .pushEnabled($0) })) {
                    SettingsRowLabel(title: L10n.t("push.enable"), systemImage: "bell")
                }
                .disabled(!canInteract)

                if push.enabled {
                    Toggle(isOn: control({ $0.push?.alwaysPushToPhone == true }, { .alwaysPushToPhone($0) })) {
                        SettingsRowLabel(title: L10n.t("push.alwaysPushToPhone"), systemImage: "macbook.and.iphone")
                    }
                    .disabled(!canInteract)

                    Toggle(isOn: control({ $0.push?.sessionAskUser == true }, { .sessionAskUser($0) })) {
                        SettingsRowLabel(title: L10n.t("push.sessionAskUser"), systemImage: "questionmark.bubble")
                    }
                    .disabled(!canInteract)
                }
            }
        } footer: {
            if let pushError = pm.lastError {
                Text(pushError)
                    .font(GookoFont.meta)
                    .foregroundStyle(.primary)
            } else if pm.isEntitled && pm.hostSupportsDirectForThisApp && pm.isAuthorized,
                let push = settings.push, push.enabled
            {
                if pm.isActiveOnHost {
                    Text(
                        "\(Image(systemName: "lock.fill")) \(L10n.t(push.alwaysPushToPhone ? "push.footerAlways" : "push.footerSmart"))"
                    )
                    .font(GookoFont.meta)
                } else {
                    Text(L10n.t("push.statusSyncing"))
                        .font(GookoFont.meta)
                }
            }
        }
    }

    private func pushStatusRow(_ text: String, systemImage: String) -> some View {
        HStack(spacing: 12) {
            Image(systemName: systemImage)
                .font(GookoFont.body)
                .foregroundStyle(.secondary)
                .symbolVariant(.none)
                .frame(width: 22, alignment: .center)
                .accessibilityHidden(true)
            Text(text)
                .font(GookoFont.secondary)
                .foregroundStyle(.secondary)
        }
        .frame(minHeight: 24)
    }

    private var quietHoursSection: some View {
        Section {
            Toggle(isOn: control({ $0.quietEnabled }, { .quietEnabled($0) })) {
                SettingsRowLabel(title: L10n.t("notify.quietHours"), systemImage: "moon")
            }
            .disabled(!canInteract)

            if settings.quietEnabled {
                Picker(selection: control({ $0.quietStart }, { .quietStart($0) })) {
                    ForEach(clockOptions(including: settings.quietStart), id: \.self) {
                        Text($0).font(GookoFont.bodyDigits).tag($0)
                    }
                } label: {
                    Text(L10n.t("notify.quietStart"))
                        .font(GookoFont.body)
                        .frame(minHeight: 24)
                }
                .disabled(!canInteract)

                Picker(selection: control({ $0.quietEnd }, { .quietEnd($0) })) {
                    ForEach(clockOptions(including: settings.quietEnd), id: \.self) {
                        Text($0).font(GookoFont.bodyDigits).tag($0)
                    }
                } label: {
                    Text(L10n.t("notify.quietEnd"))
                        .font(GookoFont.body)
                        .frame(minHeight: 24)
                }
                .disabled(!canInteract)
            }
        }
    }

    private var timeSensitiveSection: some View {
        Section {
            Toggle(isOn: control({ $0.aiTimeSensitive }, { .aiTimeSensitive($0) })) {
                SettingsRowLabel(title: L10n.t("notify.timeSensitive"), systemImage: "exclamationmark.bubble")
            }
            .disabled(!canInteract)
        } footer: {
            Text(L10n.t("notify.timeSensitiveFooter"))
                .font(GookoFont.meta)
        }
    }

    // MARK: - Actions

    /// Shows a setting as it is, and saves what the person makes of it.
    private func control<Value: Sendable>(
        _ value: @escaping @MainActor (NotificationSettings) -> Value,
        _ change: @escaping @MainActor (Value) -> NotificationSettings.Change
    ) -> Binding<Value> {
        Binding(get: { value(model.shown) }, set: { save(change($0)) })
    }

    private func save(_ change: NotificationSettings.Change) {
        let task = model.save(change, animate: animateTransition) { try await appState.request(method: $0, params: $1) }
        problem.startOver()
        // Stays until the next change: one saved right after must not hide why this one went back.
        Task { problem.changeFailed(await task.value?.textUnlessCancelled) }
    }

    private func requestPushPermission() async {
        requestingPermission = true
        defer { requestingPermission = false }
        let granted = await appState.enablePushNotifications()
        if granted, settings.push?.enabled == false { save(.pushEnabled(true)) }
    }

    private func sendTestPush() async {
        testPushResetTask?.cancel()
        testPushState = .sending
        do {
            var params: [String: JSONValue] = [:]
            if let deviceId = appState.pairing?.deviceId {
                params["deviceId"] = .string(deviceId)
            }
            let res = try await appState.request(method: .pushTest, params: params)
            let sent = res?["sent"]?.intValue ?? 0
            let errors = (res?["errors"]?.arrayValue ?? []).compactMap(\.stringValue)
            if sent > 0 && errors.isEmpty {
                problem.startOver()
                testPushState = .sent
                testPushSuccessTick += 1
                testPushResetTask = Task {
                    try? await Task.sleep(for: .seconds(2.2))
                    guard !Task.isCancelled else { return }
                    testPushState = .idle
                }
            } else {
                testPushState = .idle
                problem.changeFailed(errors.isEmpty ? L10n.t("push.testFailed") : errors.joined(separator: "\n"))
            }
        } catch {
            testPushState = .idle
            problem.changeFailed(error.textUnlessCancelled)
        }
    }

    private func askAgain() async {
        problem.startOver()
        await reload()
    }

    private func reload() async {
        defer { loading = false }
        await appState.pushManager.refreshAuthorizationStatus()
        do {
            if let answer = try await model.load({ try await appState.request(method: $0, params: $1) }) {
                loaded = true
                problem.loaded()
                if let pushConfig = answer["pushConfig"] {
                    appState.pushManager.updateHostPushFromConfig(pushConfig)
                    await appState.reconcilePushRegistration()
                }
            }
        } catch {
            problem.loadFailed(error)
        }
    }
}
