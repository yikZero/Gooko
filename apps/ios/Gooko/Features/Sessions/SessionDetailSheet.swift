import SwiftUI

/// A task's details, from its conversation: what it is and where it stands, the one thing to do next, then what it changed
/// and the rest about its pull request. Renaming, setting aside and finishing are in the menu.
public struct SessionDetailSheet: View {
    let appState: AppState
    let conversation: ConversationInfo
    let onSendPrompt: ((String) -> Void)?
    /// Opens the search of its conversation, once this sheet is away.
    let onSearch: (() -> Void)?
    @Environment(\.dismiss) private var dismiss

    @State private var info: JSONValue?
    @State private var changes: [SessionDiff.Scope: SessionDiff] = [:]
    @State private var loadingInfo = true
    @State private var loadingDiff = true
    /// The setup action under way.
    @State private var running: RpcMethod?
    @State private var problem = ScreenProblem()
    /// Bridges the switch while the request runs; then `sessions.get` is the truth again.
    @State private var prFollow: Bool?
    @State private var prFollowBusy = false

    @State private var desk = TaskDesk()
    @State private var successHapticTick = 0

    private var actionBusy: Bool { running != nil }
    private var isConnected: Bool { appState.connectionStatus == .connected }

    public init(
        appState: AppState, conversation: ConversationInfo, onSendPrompt: ((String) -> Void)? = nil,
        onSearch: (() -> Void)? = nil
    ) {
        self.appState = appState
        self.conversation = conversation
        self.onSendPrompt = onSendPrompt
        self.onSearch = onSearch
    }

    public var body: some View {
        let pr = SessionPullRequest(info)
        let action = onSendPrompt == nil ? nil : SessionNextAction.resolve(conversation: conversation, info: info)
        NavigationStack {
            GookoForm {
                Section {
                    heading(pr)
                    if let errorMessage = problem.text {
                        Text(errorMessage)
                            .font(GookoFont.meta)
                            .foregroundStyle(.primary)
                    }
                    if let action {
                        mainButton(action.title) {
                            dismiss()
                            onSendPrompt?(action.prompt)
                        }
                    } else if canMerge {
                        NavigationLink {
                            mergePage
                        } label: {
                            mainLabel(L10n.t("session.detail.merge"))
                        }
                        .navigationLinkIndicatorVisibility(.hidden)
                        .buttonStyle(.plain)
                    }
                }
                setupSection
                Section {
                    if action != nil, canMerge {
                        NavigationLink {
                            mergePage
                        } label: {
                            Text(L10n.t("session.detail.merge")).font(GookoFont.body)
                        }
                    }
                    changesRows
                    branchRow
                    if let url = (pr?.url ?? conversation.pr?.url).flatMap(URL.init(string:)) {
                        Link(destination: url) {
                            HStack(spacing: 8) {
                                Text(L10n.t("session.detail.viewOnGitHub"))
                                    .font(GookoFont.body)
                                    .foregroundStyle(.primary)
                                Spacer()
                                Image(systemName: "arrow.up.right")
                                    .font(GookoFont.metaMedium)
                                    .foregroundStyle(.secondary)
                                    .accessibilityHidden(true)
                            }
                        }
                    }
                    if pr?.isOpen == true { followToggle }
                }
                if let onSearch {
                    Section {
                        Button(L10n.t("chat.history.placeholder")) {
                            onSearch()
                            dismiss()
                        }
                        .font(GookoFont.body)
                        .foregroundStyle(.primary)
                    }
                }
            }
            .animation(.easeOut(duration: 0.18), value: loadingInfo)
            .animation(.easeOut(duration: 0.18), value: loadingDiff)
            .refreshable {
                await loadOverview()
            }
            .navigationTitle(L10n.t("session.detail.title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button {
                        dismiss()
                    } label: {
                        Image(systemName: "xmark")
                    }
                    .accessibilityLabel(L10n.t("common.close"))
                }
                ToolbarItem(placement: .topBarTrailing) { taskMenu }
            }
            // Also when its folder is back (opened again) or its setup is through.
            .loads(appState, key: conversation.setup, isLoaded: info != nil) { await loadOverview() }
            .taskDesk(desk, appState: appState)
            .sensoryFeedback(.success, trigger: successHapticTick)
        }
    }

    // MARK: - Parts

    /// What the pull request is called (without one, the task), over one line of where it stands.
    @ViewBuilder
    private func heading(_ pr: SessionPullRequest?) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(pr?.title ?? conversation.title)
                .font(GookoFont.bodySemibold)
                .foregroundStyle(.primary)
                .fixedSize(horizontal: false, vertical: true)
            if let pr {
                Text(pr.status)
                    .font(GookoFont.secondaryDigits)
                    .foregroundStyle(pr.isStuck ? AlertTone.waiting.ink : .secondary)
            } else if conversation.pr != nil, loadingInfo, info == nil {
                SkeletonBar(width: 200, height: 13).padding(.vertical, 3)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    private var taskMenu: some View {
        Menu {
            Button {
                desk.askName(conversation.id, now: conversation.title)
            } label: {
                Label(L10n.t("tasks.rename"), systemImage: "pencil")
            }
            if let task = appState.tasks.first(where: { $0.id == conversation.id }) {
                TaskParkButton(task: task, appState: appState, desk: desk)
            }
            if conversation.doneAt == nil {
                Button {
                    desk.done(appState, conversation.id)
                } label: {
                    Label(L10n.t("tasks.markDone"), systemImage: "checkmark")
                }
            } else {
                Button {
                    desk.act(appState, .tasksReopen, conversation.id)
                } label: {
                    Label(L10n.t("tasks.reopen"), systemImage: "arrow.uturn.backward")
                }
            }
        } label: {
            Image(systemName: "ellipsis")
        }
        .accessibilityLabel(L10n.t("common.more"))
        .disabled(!isConnected)
    }

    private var mergePage: some View {
        SessionMergeView(appState: appState, conversationId: conversation.id) {
            successHapticTick += 1
            await loadOverview()
        }
    }

    private func mainButton(_ title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) { mainLabel(title) }
            .buttonStyle(.pressable)
            .disabled(actionBusy)
    }

    /// The one thing to do next, in ink across the page.
    private func mainLabel(_ title: String) -> some View {
        Text(title)
            .font(GookoFont.bodySemibold)
            .foregroundStyle(Color(uiColor: ChatPalette.composerActionIcon))
            .frame(maxWidth: .infinity, minHeight: 48)
            .background(Color(uiColor: ChatPalette.composerActionFill), in: Capsule())
            .contentShape(Capsule())
    }

    /// Its folder is being set up, or that failed.
    @ViewBuilder
    private var setupSection: some View {
        let setupErr = info?["error"]?.stringValue ?? conversation.error
        // Put away: only its folder, which comes back when it is written in.
        let isUnready = conversation.setup != "ready" && conversation.setup != "archived"
        if isUnready || setupErr?.isEmpty == false {
            Section {
                if isUnready {
                    Text(localizedSetupStatus(conversation.setup))
                        .font(GookoFont.body)
                        .foregroundStyle(conversation.setup == "failed" ? AlertTone.waiting.ink : .secondary)
                }
                if let setupErr, !setupErr.isEmpty {
                    Text(setupErr)
                        .font(GookoFont.meta)
                        .foregroundStyle(.primary)
                }
                if conversation.setup == "failed" {
                    setupButton(L10n.t("session.detail.retrySetup"), .sessionsSetupRetry)
                    setupButton(L10n.t("session.detail.skipSetup"), .sessionsSetupSkip)
                }
            }
        }
    }

    private func setupButton(_ title: String, _ method: RpcMethod) -> some View {
        Button {
            Task { await runSetupAction(method) }
        } label: {
            HStack {
                Text(title)
                Spacer(minLength: 8)
                if running == method { ProgressView().controlSize(.small) }
            }
            .font(GookoFont.body)
        }
        .disabled(actionBusy || !isConnected)
    }

    /// Merging is offered as the server has it among the steps: not for a draft, nor with a conflict.
    private var canMerge: Bool {
        info?["steps"]?.arrayValue?.contains { $0["kind"]?.stringValue == "merge" } ?? false
    }

    private func infoRow<Value: View>(_ label: String, @ViewBuilder value: () -> Value) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(label)
                .font(GookoFont.body)
                .foregroundStyle(.primary)
            Spacer(minLength: 8)
            value()
        }
    }

    @ViewBuilder
    private var branchRow: some View {
        if let branch = info?["branch"]?.stringValue ?? conversation.branch, !branch.isEmpty {
            NavigationLink {
                SessionBranchView(branch: branch, base: info?["base"]?.stringValue)
            } label: {
                Text(L10n.t("session.detail.branchInfo")).font(GookoFont.body)
            }
        }
    }

    private var followToggle: some View {
        Toggle(
            isOn: Binding(
                get: { prFollow ?? info?["prFollow"]?.boolValue ?? false },
                set: { on in Task { await setPrFollow(on) } })
        ) {
            VStack(alignment: .leading, spacing: 2) {
                Text(L10n.t("session.detail.autoFollowUp"))
                    .font(GookoFont.body)
                Text(L10n.t("session.detail.autoFollowUpDesc"))
                    .font(GookoFont.meta)
                    .foregroundStyle(.secondary)
            }
        }
        .disabled(actionBusy || prFollowBusy || !isConnected)
    }

    /// What the session changed, one row for what its branch has and one for what is not committed: on the way to the
    /// merge button, and out of the way of it.
    @ViewBuilder
    private var changesRows: some View {
        if conversation.setup == "ready" {
            if loadingDiff && changes.isEmpty {
                infoRow(L10n.t("changes.title")) { SkeletonBar(width: 96, height: 13) }
            } else if changes.count == 2, changes.values.allSatisfy(\.files.isEmpty) {
                infoRow(L10n.t("changes.title")) {
                    Text(L10n.t("changes.none")).font(GookoFont.secondary).foregroundStyle(.secondary)
                }
            } else {
                changesRow(.branch, title: L10n.t("changes.title"))
                changesRow(.working, title: L10n.t("changes.uncommitted"))
            }
        }
    }

    @ViewBuilder
    private func changesRow(_ scope: SessionDiff.Scope, title: String) -> some View {
        if let diff = changes[scope], !diff.files.isEmpty {
            NavigationLink {
                SessionChangesView(
                    appState: appState, conversationId: conversation.id, scope: scope, title: title, diff: diff)
            } label: {
                infoRow(title) {
                    HStack(spacing: 8) {
                        Text(L10n.plural("changes.files", count: diff.files.count))
                            .font(GookoFont.secondaryDigits)
                            .foregroundStyle(.secondary)
                        DiffCounts(added: diff.totalAdded, removed: diff.totalRemoved)
                    }
                    .lineLimit(1)
                }
            }
        }
    }

    // MARK: - Requests

    private func loadOverview() async {
        loadingInfo = true
        loadingDiff = conversation.setup == "ready"
        problem.loaded()

        async let infoLoad: Void = loadSessionInfo()
        async let diffLoad: Void = loadChanges()
        _ = await (infoLoad, diffLoad)
    }

    private func setPrFollow(_ enabled: Bool) async {
        prFollowBusy = true
        defer { prFollowBusy = false }
        prFollow = enabled
        do {
            let res = try await appState.request(
                method: .sessionsPrSetFollowed,
                params: ["id": .string(conversation.id), "enabled": .bool(enabled)],
                timeout: .seconds(15)
            )
            // The server's answer stands until the next `sessions.get` says otherwise.
            prFollow = res?["prFollow"]?.boolValue ?? enabled
        } catch {
            prFollow = nil
            problem.changeFailed(error.textUnlessCancelled)
        }
    }

    private func loadSessionInfo() async {
        defer { loadingInfo = false }
        do {
            info = try await appState.request(
                method: .sessionsGet,
                params: ["id": .string(conversation.id)],
                timeout: .seconds(25)
            )
            prFollow = nil
        } catch {
            problem.loadFailed(error)
        }
    }

    private func loadChanges() async {
        defer { loadingDiff = false }
        guard conversation.setup == "ready" else { return }
        async let branch = loadChanges(.branch)
        async let working = loadChanges(.working)
        changes = await [.branch: branch, .working: working].compactMapValues { $0 }
    }

    private func loadChanges(_ scope: SessionDiff.Scope) async -> SessionDiff? {
        do {
            return try await appState.fetch(
                SessionDiff.self, method: .sessionsDiffGet,
                params: ["id": .string(conversation.id), "scope": .string(scope.rawValue)],
                timeout: .seconds(25))
        } catch {
            if problem.text == nil { problem.loadFailed(error) }
            return changes[scope]
        }
    }

    private func runSetupAction(_ method: RpcMethod) async {
        running = method
        problem.startOver()
        defer { running = nil }
        do {
            _ = try await appState.request(
                method: method, params: ["id": .string(conversation.id)]
            )
            await loadOverview()
        } catch {
            problem.changeFailed(error.textUnlessCancelled)
        }
    }

    // MARK: - Formatting

    private func localizedSetupStatus(_ raw: String) -> String {
        switch raw {
        case "ready": L10n.t("session.setup.ready")
        case "preparing": L10n.t("session.setup.preparing")
        case "failed": L10n.t("session.setup.failed")
        default: raw
        }
    }

}

/// The branch a task works on, a page behind its details.
private struct SessionBranchView: View {
    let branch: String
    let base: String?

    var body: some View {
        GookoForm {
            Section {
                row(L10n.t("session.detail.branch"), branch)
                if let base, !base.isEmpty { row(L10n.t("session.detail.base"), base) }
            }
        }
        .navigationTitle(L10n.t("session.detail.branchInfo"))
        .navigationBarTitleDisplayMode(.inline)
    }

    private func row(_ label: String, _ name: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(label)
                .font(GookoFont.secondary)
                .foregroundStyle(.secondary)
            Text(name)
                .font(GookoFont.secondaryMono)
                .foregroundStyle(.primary)
                .textSelection(.enabled)
        }
        .accessibilityElement(children: .combine)
    }
}

/// Calm breathing placeholder bar shared by inline loading skeletons across iOS views.
struct SkeletonBar: View {
    var width: CGFloat? = nil
    var height: CGFloat = 12
    var radius: CGFloat = 6

    @State private var dim = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        RoundedRectangle(cornerRadius: radius, style: .continuous)
            .fill(Color.primary.opacity(0.09))
            .frame(width: width, height: height)
            .opacity(dim ? 0.42 : 1.0)
            .onAppear {
                // Reduce Motion: a still shape instead of one that breathes.
                guard !reduceMotion else { return }
                withAnimation(.easeInOut(duration: 1.05).repeatForever(autoreverses: true)) {
                    dim = true
                }
            }
            .accessibilityHidden(true)
    }
}
