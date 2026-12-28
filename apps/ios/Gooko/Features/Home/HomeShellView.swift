import SwiftUI

enum HomeRoute: Hashable {
    /// A project's page (Home's second level), or `TaskMap.noProjectId` for what is in none.
    case project(String)
    /// What is running, set aside or done (the inbox).
    case tasks(TaskInbox.Shelf)
    /// `title`: what it is called, for one that is not in the list (a task finished a while ago) until it has loaded.
    case conversation(String, jumpSeq: Int? = nil, title: String? = nil)
}

/// Home, the first tab: the assistants, then every project, the most recently active first (and "No project" last) — the
/// first of two levels;
/// a project opens to its tasks (`ProjectSessionsView`).
struct HomeShellView: View {
    @Bindable var appState: AppState
    @Binding var path: [HomeRoute]
    let onOpenSettings: () -> Void
    let onNewTask: () -> Void
    @State private var showAllAssistants = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let assistants = appState.conversations.homeAssistants
        let projects = HomeProjectItem.build(
            projects: appState.projects.map { ($0.id, $0.title) }, tasks: appState.tasks,
            conversations: appState.conversations, noProjectTitle: L10n.t("home.noProject"))
        let isConnected = appState.connectionStatus == .connected

        NavigationStack(path: $path) {
            List {
                // Only states that need the owner (re-pair). Connecting and offline sit quietly under the title.
                if appState.connectionStatus.isTerminalError {
                    Section {
                        connectionBanner
                            .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 8, trailing: 16))
                            .listRowSeparator(.hidden)
                            .listRowBackground(Color.clear)
                    }
                    .listSectionSeparator(.hidden)
                }
                if !assistants.isEmpty {
                    assistantSection(assistants, isConnected: isConnected)
                    if !projects.isEmpty {
                        projectSection(projects, isConnected: isConnected)
                    }
                }
            }
            // The system list as it is: its own background and press highlight (a clear row background turns that off).
            .listStyle(.plain)
            .listSectionSpacing(.compact)
            .contentMargins(.bottom, 16, for: .scrollContent)
            .overlay {
                if assistants.isEmpty {
                    if appState.connectionStatus.isTerminalError {
                        EmptyView()  // the banner above says what to do
                    } else if appState.presentedStatus == .connected {
                        ContentUnavailableView(L10n.t("home.empty.noProjects"), systemImage: "tray")
                    } else {
                        ContentUnavailableView(
                            L10n.t("home.empty.connecting"), systemImage: "antenna.radiowaves.left.and.right")
                    }
                }
            }
            // Awaited, so the spinner stays until the connection is checked; it never tears down a working socket.
            .refreshable {
                await appState.refresh()
            }
            .navigationTitle("Gooko")
            .navigationSubtitle(inlineSubtitle)
            .toolbarTitleDisplayMode(.inlineLarge)
            .navigationDestination(for: HomeRoute.self) { route in
                HomeDestination(appState: appState, route: route, path: $path)
            }
            .toolbar {
                // Nothing while things work; a quiet status only once a drop lasts (`ShownConnection`).
                // Tapping it reconnects at once (pull to refresh does too).
                if appState.presentedStatus == .connecting || appState.presentedStatus == .offline {
                    ToolbarItem(placement: .largeSubtitle) {
                        Button {
                            appState.reconnectNow()
                        } label: {
                            HStack(spacing: 6) {
                                ProgressView()
                                    .controlSize(.mini)
                                Text(
                                    appState.presentedStatus == .offline
                                        ? L10n.t("status.waitingNetwork") : L10n.t("status.connecting")
                                )
                                .font(GookoFont.secondary)
                                .foregroundStyle(.secondary)
                            }
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.pressable)
                        .disabled(appState.connectionStatus.isTerminalError)
                        .accessibilityElement(children: .combine)
                        .accessibilityHint(L10n.t("home.reconnectHint"))
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button(action: onOpenSettings) {
                        Image(systemName: "gearshape")
                    }
                    .accessibilityLabel(L10n.t("settings.title"))
                }
                ToolbarSpacer(.fixed, placement: .topBarTrailing)
                ToolbarItem(placement: .topBarTrailing) {
                    // The one way a task starts (always openable so thoughts can be drafted offline).
                    Button(action: onNewTask) {
                        Image(systemName: "square.and.pencil")
                    }
                    .accessibilityLabel(L10n.t("tasks.new"))
                }
            }
        }
    }

    private func assistantSection(_ assistants: [ConversationInfo], isConnected: Bool) -> some View {
        let split = splitAssistants(assistants)
        let visibleAssistants = showAllAssistants ? split.primary + split.overflow : split.primary
        return Section {
            ForEach(visibleAssistants) { conv in
                let assistant = appState.assistants.first(where: { $0.conversationId == conv.id })
                NavigationLink(value: HomeRoute.conversation(conv.id)) {
                    ConversationRow(
                        conversation: conv,
                        assistantAvatar: assistant?.avatar,
                        draftPreview: appState.draftStore.draftPreview(for: conv.id)
                    )
                }
                .navigationLinkIndicatorVisibility(.hidden)
                .gookoListRow(separatorFrom: ConversationRow.separatorInset)
                .swipeActions(edge: .leading, allowsFullSwipe: true) {
                    if conv.unread && isConnected {
                        Button {
                            UIImpactFeedbackGenerator(style: .light).impactOccurred()
                            appState.markRead(conversation: conv.id)
                        } label: {
                            Label(L10n.t("home.markRead"), systemImage: "checkmark.bubble")
                        }
                        .tint(.gray)
                    }
                }
                .conversationContextMenu(
                    conversation: conv,
                    assistantTint: assistant?.tint,
                    appState: appState,
                    onOpen: { path.append(HomeRoute.conversation(conv.id)) }
                )
            }
            if !showAllAssistants && !split.overflow.isEmpty {
                Button {
                    if reduceMotion {
                        showAllAssistants = true
                    } else {
                        withAnimation(.snappy(duration: 0.22)) { showAllAssistants = true }
                    }
                } label: {
                    Text(L10n.plural("home.moreAssistants", count: split.overflow.count))
                        .font(GookoFont.secondary)
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.pressable)
                .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
            }
        }
        .listSectionSeparator(.hidden)
    }

    private func projectSection(_ projects: [HomeProjectItem], isConnected: Bool) -> some View {
        Section {
            ForEach(projects) { item in
                NavigationLink(value: HomeRoute.project(item.id)) {
                    HomeProjectRow(
                        item: item, listName: item.lead.map { appState.taskListName($0.list) } ?? "")
                }
                .navigationLinkIndicatorVisibility(.hidden)
                .gookoListRow(separatorFrom: ConversationRow.separatorInset)
                .swipeActions(edge: .leading, allowsFullSwipe: true) {
                    let unread = item.unreadTaskIds
                    if !unread.isEmpty && isConnected {
                        Button {
                            UIImpactFeedbackGenerator(style: .light).impactOccurred()
                            appState.markAllRead(conversations: unread)
                        } label: {
                            Label(L10n.t("home.markRead"), systemImage: "checkmark.bubble")
                        }
                        .tint(.gray)
                    }
                }
            }
        } header: {
            gookoListHeader(L10n.t("home.section.projects"))
        }
        .listSectionSeparator(.hidden)
    }

    /// Shown only for states automatic reconnects cannot fix (revoked, bad credential, certificate changed).
    private var connectionBanner: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label(appState.connectionStatus.displayLabel, systemImage: "exclamationmark.triangle.fill")
                .font(GookoFont.secondarySemibold)
                .foregroundStyle(AlertTone.unpaired.ink)
            Text(L10n.t("home.terminalBanner"))
                .font(GookoFont.meta)
                .foregroundStyle(.secondary)
            Button(action: onOpenSettings) {
                Text(L10n.t("home.repairAction"))
                    .font(GookoFont.metaSemibold)
                    .foregroundStyle(Color(uiColor: ChatPalette.composerActionIcon))
            }
            .buttonStyle(.borderedProminent)
            .buttonBorderShape(.capsule)
            .tint(Color(uiColor: ChatPalette.composerActionFill))
            .controlSize(.small)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(AlertTone.unpaired.color.opacity(0.1), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    private var inlineSubtitle: String {
        if appState.presentedStatus == .offline { return L10n.t("status.waitingNetwork") }
        if appState.presentedStatus == .connecting { return L10n.t("status.connecting") }
        return ""
    }

    private func splitAssistants(_ list: [ConversationInfo]) -> (
        primary: [ConversationInfo], overflow: [ConversationInfo]
    ) {
        guard list.count > 3 else { return (list, []) }
        var primary: [ConversationInfo] = []
        var quiet: [ConversationInfo] = []
        for conv in list {
            let hasDraft = !(appState.draftStore.draftPreview(for: conv.id)?.isEmpty ?? true)
            if conv.kind == "main" || conv.shownMark != nil || hasDraft {
                primary.append(conv)
            } else {
                quiet.append(conv)
            }
        }
        while primary.count < 3, !quiet.isEmpty {
            primary.append(quiet.removeFirst())
        }
        return (primary, quiet)
    }
}

extension [ConversationInfo] {
    /// The assistants as Home lists them: the person's Gooko first, then the rest by latest activity.
    var homeAssistants: [ConversationInfo] {
        filter { conv in
            conv.setup != "archived" && (conv.kind == "main" || conv.kind == "assistant")
        }
        .sorted { lhs, rhs in
            if lhs.kind == "main" { return true }
            if rhs.kind == "main" { return false }
            return lhs.updatedAt > rhs.updatedAt
        }
    }
}

struct ConversationRow: View {
    let conversation: ConversationInfo
    var assistantAvatar: AvatarSpec? = nil
    var projectBadgeTitle: String? = nil
    var draftPreview: String? = nil
    /// The task a session does, where the row stands for both (search): its mark is the row's.
    var task: TaskInfo? = nil
    /// One line of preview: session rows in a list of tasks and sessions. Assistant rows always keep two lines (space for
    /// both reserved, so every assistant row is the same height, as in a messenger's chat list).
    var compactPreview = false

    nonisolated static let avatarSize: CGFloat = 44
    nonisolated static let avatarGap: CGFloat = 12
    /// Leading inset of the row separator for avatar rows so hairlines align with the text column.
    nonisolated static let separatorInset: CGFloat = avatarSize + avatarGap

    private var isAssistant: Bool {
        conversation.kind == "main" || conversation.kind == "assistant"
    }

    private var mark: RowMark? { isAssistant ? conversation.shownMark : task?.mark }

    /// What its mark says.
    private var spoken: String {
        task.flatMap { TaskText.markWord($0, listName: "") } ?? mark?.word ?? ""
    }

    var body: some View {
        Group {
            if isAssistant {
                assistantRow
            } else {
                sessionRow
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityValue(spoken)
    }

    private var assistantRow: some View {
        HStack(alignment: .top, spacing: Self.avatarGap) {
            assistantAvatarView
                .frame(width: Self.avatarSize, height: Self.avatarSize)
                .padding(.top, 2)

            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .center, spacing: 8) {
                    Text(conversation.title)
                        .font(GookoFont.bodySemibold)
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                        .layoutPriority(1)
                    Spacer(minLength: 4)
                    trailingTime
                }
                secondLine
            }
        }
    }

    /// Calm, avatar-free row for coding sessions: full-width title/preview + quiet PR tag.
    /// Set like a task's row (medium title, 3pt to the line under it), as the two share a project's list.
    private var sessionRow: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(conversation.title)
                    .font(GookoFont.bodyMedium)
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                    .layoutPriority(1)
                Spacer(minLength: 4)
                trailingTime
            }

            secondLine

            if (projectBadgeTitle?.isEmpty == false) || conversation.pr != nil || conversation.doneAt != nil {
                HStack(spacing: 8) {
                    if let projectBadgeTitle, !projectBadgeTitle.isEmpty {
                        Text(projectBadgeTitle)
                            .font(GookoFont.metaMedium)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                    if conversation.doneAt != nil {
                        Text(L10n.t("tasks.reason.done"))
                            .font(GookoFont.metaMedium)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                    if let pr = conversation.pr {
                        PrStatusTag(pr: pr)
                    }
                }
                .padding(.top, 1)
            }
        }
    }

    /// The preview, and at its end the mark: under the time, beside the preview's first line.
    @ViewBuilder
    private var secondLine: some View {
        if let mark {
            previewView.endingIn(mark)
        } else {
            previewView
        }
    }

    @ViewBuilder
    private var previewView: some View {
        if let draftPreview, !draftPreview.isEmpty {
            let tag: Text = Text(L10n.t("home.draftTag")).foregroundStyle(.primary)
            let draft: Text = Text(draftPreview).foregroundStyle(.secondary)
            Text("\(tag)\(draft)")
                .font(GookoFont.secondary)
                .lineLimit(2, reservesSpace: isAssistant)
        } else if let previewText = displayPreview {
            Text(previewText)
                .font(GookoFont.secondary)
                .foregroundStyle(.secondary)
                .lineLimit(compactPreview && !isAssistant ? 1 : 2, reservesSpace: isAssistant)
        } else if isAssistant {
            // Nothing said yet: the same height as the rows around it.
            Text(verbatim: "")
                .font(GookoFont.secondary)
                .lineLimit(2, reservesSpace: true)
                .accessibilityHidden(true)
        }
    }

    private var displayPreview: String? {
        if let preview = conversation.preview, !preview.isEmpty {
            return preview
        }
        if conversation.setup == "preparing" {
            return L10n.t("home.setupPreparing")
        }
        if conversation.running {
            return L10n.t("home.running")
        }
        return nil
    }

    private var assistantAvatarView: some View {
        AssistantAvatar(conversation: conversation, spec: assistantAvatar)
    }

    @ViewBuilder
    private var trailingTime: some View {
        if conversation.setup == "failed" {
            Text(L10n.t("common.failed"))
                .font(GookoFont.metaMedium)
                .foregroundStyle(AlertTone.waiting.ink)
                .lineLimit(1)
                .fixedSize(horizontal: true, vertical: false)
        } else {
            RelativeTimeText(millis: conversation.updatedAt)
                .font(GookoFont.metaDigits)
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .fixedSize(horizontal: true, vertical: false)
        }
    }
}
