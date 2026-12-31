import SwiftUI

/// A task's details, from its conversation: what it is and where it stands, the one thing to do next, then what it changed
/// and the rest about its pull request. Of several, each has a page of its own. Renaming, setting aside and finishing are in the menu.
public struct SessionDetailSheet: View {
    let appState: AppState
    let conversation: ConversationInfo
    let onSendPrompt: ((String) -> Void)?
    /// Opens the search of its conversation, once this sheet is away.
    let onSearch: (() -> Void)?
    /// The person finished the task from here.
    let onFinished: (() -> Void)?
    @Environment(\.dismiss) private var dismiss

    @State private var info: JSONValue?
    @State private var changes: [SessionDiff.Scope: SessionDiff] = [:]
    @State private var loadingInfo = true
    @State private var loadingDiff = true
    /// The setup action under way.
    @State private var running: RpcMethod?
    @State private var problem = ScreenProblem()
    /// Bridges a pull request's switch, by its number, while the request runs; then `sessions.get` is the truth again.
    @State private var prFollow: [Int: Bool] = [:]
    @State private var prFollowBusy = false
    @State private var showsMerge = false

    @State private var desk = TaskDesk()
    @State private var successHapticTick = 0

    private var actionBusy: Bool { running != nil }
    private var isConnected: Bool { appState.connectionStatus == .connected }
    /// The first answer is there, whatever it is; without the computer it shows what this phone knows. Once shown it
    /// stays, also while it loads again.
    @State private var isReady = false

    public init(
        appState: AppState, conversation: ConversationInfo, onSendPrompt: ((String) -> Void)? = nil,
        onSearch: (() -> Void)? = nil, onFinished: (() -> Void)? = nil
    ) {
        self.appState = appState
        self.conversation = conversation
        self.onSendPrompt = onSendPrompt
        self.onSearch = onSearch
        self.onFinished = onFinished
    }

    public var body: some View {
        let prs = SessionPullRequest.all(info)
        let pr = prs.count == 1 ? prs.first : nil
        let action = nextAction(pr)
        NavigationStack {
            GookoForm {
                Section {
                    SessionHeading(
                        title: pr?.title ?? conversation.title, pr: pr,
                        line: prs.count > 1 ? SessionPullRequest.summary(prs) : nil,
                        isLoading: conversation.pr != nil && loadingInfo && info == nil)
                    if let errorMessage = problem.text {
                        ProblemText(errorMessage)
                    }
                    leadButton(action, pr) { showsMerge = true }
                }
                if prs.count > 1 {
                    Section { ForEach(prs, id: \.number) { prRow($0) } }
                }
                setupSection
                Section {
                    if let onSearch {
                        Button {
                            onSearch()
                            dismiss()
                        } label: {
                            HStack(spacing: 8) {
                                Text(L10n.t("chat.history.placeholder"))
                                    .font(GookoFont.body)
                                    .foregroundStyle(.primary)
                                Spacer()
                                Image(icon: .magnifyingGlass)
                                    .font(GookoFont.metaMedium)
                                    .foregroundStyle(.muted)
                            }
                        }
                    }
                    if action != nil, let pr, pr.canMerge { mergeRow(pr) }
                    changesRows
                    branchRow
                    if prs.count < 2 { gitHubRow(pr?.url ?? conversation.pr?.url) }
                    if let pr, pr.isOpen { followToggle(pr) }
                }
            }
            .pullToRefresh {
                await loadOverview()
            }
            // Laid out once it is known what there is, and faded in where it stands: rows that came one by one would push
            // each other about while the sheet still slides up. The list itself never moves with an animation.
            .animation(.easeOut(duration: 0.18)) { $0.opacity(isReady ? 1 : 0) }
            .accessibilityHidden(!isReady)
            .background(Color(uiColor: PageMetrics.sheetGround).ignoresSafeArea())
            .overlay { if !isReady { LateSpinner() } }
            .navigationDestination(isPresented: $showsMerge) {
                if let pr { mergePage(pr) }
            }
            .navigationTitle(L10n.t("session.detail.title"))
            .navigationBarTitleDisplayMode(.inline)
            .sheetClose(busy: desk.isWaiting(conversation.id)) { dismiss() }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) { taskMenu }
            }
            .onChange(of: !loadingInfo || !isConnected, initial: true) { _, known in
                if known { isReady = true }
            }
            // Also when its folder is back (opened again) or its setup is through.
            .loads(appState, key: conversation.setup, isLoaded: info != nil) { await loadOverview() }
            .taskDesk(desk, appState: appState)
            .sensoryFeedback(.success, trigger: successHapticTick)
        }
    }

    // MARK: - Parts

    private var taskMenu: some View {
        Menu {
            Button {
                desk.askName(conversation.id, now: conversation.title)
            } label: {
                Label(L10n.t("tasks.rename"), icon: .pencil)
            }
            if let task = appState.tasks.first(where: { $0.id == conversation.id }) {
                TaskParkButton(task: task, appState: appState, desk: desk)
            }
            if conversation.doneAt == nil {
                Button {
                    desk.done(appState, conversation.id, then: onFinished)
                } label: {
                    Label(L10n.t("tasks.markDone"), icon: .checkmark1)
                }
            } else {
                Button {
                    desk.act(appState, .tasksReopen, conversation.id)
                } label: {
                    Label(L10n.t("tasks.reopen"), icon: .arrowUndoUp)
                }
            }
        } label: {
            if desk.isWaiting(conversation.id) {
                ProgressView()
            } else {
                Image(icon: .dotGrid1x3Horizontal)
            }
        }
        .accessibilityLabel(L10n.t("common.more"))
        .disabled(!isConnected || desk.isWaiting(conversation.id))
    }

    /// What to ask next: for commits without a pull request whatever the others are at, else for the pull request shown.
    private func nextAction(_ pr: SessionPullRequest?) -> SessionNextAction? {
        guard onSendPrompt != nil else { return nil }
        let work = info?["next"]?.stringValue == "open_pr" ? info : pr?.work
        return SessionNextAction.resolve(conversation: conversation, info: work)
    }

    private func send(_ prompt: String) {
        dismiss()
        onSendPrompt?(prompt)
    }

    /// The one thing to do next, over the rest: what to ask for, else merging.
    @ViewBuilder
    private func leadButton(
        _ action: SessionNextAction?, _ pr: SessionPullRequest?, openMerge: @escaping () -> Void
    ) -> some View {
        if let action {
            WideButton(title: action.title) { send(action.prompt) }
                .disabled(actionBusy)
                .sheetBlockRow()
        } else if pr?.canMerge == true {
            WideButton(title: L10n.t("session.detail.merge"), action: openMerge)
                .sheetBlockRow()
        }
    }

    private func prRow(_ pr: SessionPullRequest) -> some View {
        NavigationLink {
            prPage(pr)
        } label: {
            VStack(alignment: .leading, spacing: 4) {
                Text(pr.title ?? conversation.title)
                    .font(GookoFont.body)
                    .foregroundStyle(pr.isOpen ? .primary : Color.muted)
                    .lineLimit(1)
                Text(pr.status)
                    .font(GookoFont.secondaryDigits)
                    .foregroundStyle(pr.isStuck ? AlertTone.waiting.ink : .muted)
            }
            .accessibilityElement(children: .combine)
        }
    }

    /// One of several: what the details of a task with one say of it.
    private func prPage(_ pr: SessionPullRequest) -> some View {
        let action =
            onSendPrompt == nil ? nil : SessionNextAction.resolve(conversation: conversation, info: pr.work)
        return PageWithMerge { openMerge in
            GookoForm {
                Section {
                    SessionHeading(title: pr.title ?? conversation.title, pr: pr)
                    if let errorMessage = problem.text {
                        ProblemText(errorMessage)
                    }
                    leadButton(action, pr, openMerge: openMerge)
                }
                Section {
                    if action != nil, pr.canMerge { mergeRow(pr) }
                    gitHubRow(pr.url)
                    if pr.isOpen { followToggle(pr) }
                }
            }
        } merge: {
            mergePage(pr)
        }
        .navigationTitle(L10n.t("session.detail.prTitle", String(pr.number)))
        .navigationBarTitleDisplayMode(.inline)
    }

    private func mergeRow(_ pr: SessionPullRequest) -> some View {
        NavigationLink {
            mergePage(pr)
        } label: {
            Text(L10n.t("session.detail.merge")).font(GookoFont.body)
        }
    }

    @ViewBuilder
    private func gitHubRow(_ address: String?) -> some View {
        if let url = address.flatMap(URL.init(string:)) {
            Link(destination: url) {
                HStack(spacing: 8) {
                    Text(L10n.t("session.detail.viewOnGitHub"))
                        .font(GookoFont.body)
                        .foregroundStyle(.primary)
                    Spacer()
                    Image(icon: .arrowUpRight)
                        .font(GookoFont.metaMedium)
                        .foregroundStyle(.muted)
                }
            }
        }
    }

    private func mergePage(_ pr: SessionPullRequest) -> some View {
        SessionMergeView(appState: appState, conversation: conversation, pr: pr) {
            successHapticTick += 1
            await loadOverview()
        }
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
                        .foregroundStyle(conversation.setup == "failed" ? AlertTone.waiting.ink : .muted)
                }
                if let setupErr, !setupErr.isEmpty {
                    ProblemText(setupErr)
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

    private func infoRow<Value: View>(_ label: String, @ViewBuilder value: () -> Value) -> some View {
        HStack(spacing: 12) {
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

    private func followToggle(_ pr: SessionPullRequest) -> some View {
        Toggle(
            isOn: Binding(
                get: { prFollow[pr.number] ?? pr.isFollowed },
                set: { on in Task { await setPrFollow(pr, on) } })
        ) {
            RowText(title: L10n.t("session.detail.autoFollowUp"), hint: L10n.t("session.detail.autoFollowUpDesc"))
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
                ValueRow(title: L10n.t("changes.title"), value: L10n.t("changes.none"))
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
                            .font(GookoFont.bodyDigits)
                            .foregroundStyle(.muted)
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

    private func setPrFollow(_ pr: SessionPullRequest, _ enabled: Bool) async {
        prFollowBusy = true
        defer { prFollowBusy = false }
        prFollow[pr.number] = enabled
        var params: [String: JSONValue] = ["id": .string(conversation.id), "enabled": .bool(enabled)]
        if let url = pr.url { params["pr"] = .string(url) }
        do {
            let res = try await appState.request(
                method: .sessionsPrSetFollowed,
                params: params,
                timeout: .seconds(15)
            )
            // The server's answer stands until the next `sessions.get` says otherwise.
            prFollow[pr.number] = res?["prFollow"]?.boolValue ?? enabled
        } catch {
            prFollow[pr.number] = nil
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
            prFollow = [:]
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
        case "preparing": L10n.t("session.setup.preparing")
        case "failed": L10n.t("session.setup.failed")
        default: raw
        }
    }
}

/// A page that opens the merging of its pull request from a button of its own.
private struct PageWithMerge<Page: View, Merge: View>: View {
    @ViewBuilder let page: (_ openMerge: @escaping () -> Void) -> Page
    @ViewBuilder let merge: () -> Merge
    @State private var showsMerge = false

    var body: some View {
        page { showsMerge = true }
            .navigationDestination(isPresented: $showsMerge, destination: merge)
    }
}

/// What the pull request is called (without one or with several, the task), over one line of its number and where it stands.
struct SessionHeading: View {
    let title: String
    let pr: SessionPullRequest?
    /// Of several pull requests, where they stand together.
    var line: String?
    var isLoading = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title)
                .font(GookoFont.bodySemibold)
                .foregroundStyle(.primary)
                .fixedSize(horizontal: false, vertical: true)
            if let pr {
                Text(pr.status)
                    .font(GookoFont.secondaryDigits)
                    .foregroundStyle(pr.isStuck ? AlertTone.waiting.ink : .muted)
            } else if let line {
                Text(line)
                    .font(GookoFont.secondaryDigits)
                    .foregroundStyle(.muted)
            } else if isLoading {
                SkeletonBar(width: 200, height: 13).padding(.vertical, 3)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

/// Says that something is on its way once it has taken a while: most answers are there before that.
private struct LateSpinner: View {
    @State private var isLate = false

    var body: some View {
        ZStack { if isLate { ProgressView() } }
            .task {
                guard (try? await Task.sleep(for: .milliseconds(500))) != nil else { return }
                withAnimation(.easeOut(duration: 0.2)) { isLate = true }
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
                .foregroundStyle(.muted)
            Text(name)
                .font(GookoFont.bodyMono)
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
