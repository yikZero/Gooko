import SwiftUI

enum HomeRoute: Hashable {
    /// A project's page (Home's second level), or `TaskMap.noProjectId` for what is in none.
    case project(String)
    /// What is running, set aside or done (the inbox).
    case tasks(TaskInbox.Shelf)
    /// What waits to be started (the inbox).
    case toStart
    case search(HomeSearch = HomeSearch())
    /// `title`: what it is called, for one that is not in the list (a task finished a while ago) until it has loaded.
    case conversation(String, jumpSeq: Int? = nil, title: String? = nil)
}

/// Home: the assistants, then every project, the most recently active first (and "No project" last), the first of two
/// levels; a project opens to its tasks (`ProjectSessionsView`). Settings and search are in the bar.
struct HomeShellView: View {
    @Bindable var appState: AppState
    @Binding var path: [HomeRoute]
    let onOpenSettings: () -> Void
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
                            .listRowInsets(
                                EdgeInsets(top: 6, leading: PageMetrics.margin, bottom: 8, trailing: PageMetrics.margin)
                            )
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
            .gookoList()
            .overlay {
                if assistants.isEmpty {
                    if appState.connectionStatus.isTerminalError {
                        EmptyView()  // the banner above says what to do
                    } else if appState.presentedStatus == .connected {
                        ContentUnavailableView(L10n.t("home.empty.noProjects"), icon: .inbox)
                    } else {
                        ContentUnavailableView(
                            L10n.t("home.empty.connecting"), icon: .liveFull)
                    }
                }
            }
            // Awaited, so the spinner stays until the connection is checked; it never tears down a working socket.
            .refreshable {
                await appState.refresh()
            }
            .navigationTitle(L10n.t("tab.home"))
            .navigationBarTitleDisplayMode(.inline)
            .navigationDestination(for: HomeRoute.self) { route in
                HomeDestination(appState: appState, route: route, path: $path)
            }
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button(action: onOpenSettings) {
                        Image(icon: .settingsGear2)
                    }
                    .accessibilityLabel(L10n.t("settings.title"))
                }
                // Nothing while things work; in the title's place once a drop lasts (`ShownConnection`).
                // Tapping it reconnects at once (pull to refresh does too).
                if let status = statusLine {
                    ToolbarItem(placement: .principal) {
                        Button {
                            appState.reconnectNow()
                        } label: {
                            HStack(spacing: 6) {
                                ProgressView()
                                    .controlSize(.mini)
                                Text(status)
                                    .font(GookoFont.secondary)
                                    .foregroundStyle(.muted)
                                    .lineLimit(1)
                            }
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.pressable)
                        .accessibilityElement(children: .combine)
                        .accessibilityHint(L10n.t("home.reconnectHint"))
                    }
                    .sharedBackgroundVisibility(.hidden)
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        path.append(.search())
                    } label: {
                        Image(icon: .magnifyingGlass)
                    }
                    .accessibilityLabel(L10n.t("common.search"))
                }
            }
        }
    }

    private func assistantSection(_ assistants: [ConversationInfo], isConnected: Bool) -> some View {
        let split = splitAssistants(assistants)
        let visibleAssistants = (showAllAssistants ? split.primary + split.overflow : split.primary).inPlace
        return Section {
            ForEach(visibleAssistants) { conv in
                let assistant = appState.assistants.first(where: { $0.conversationId == conv.id })
                NavigationLink(value: HomeRoute.conversation(conv.id)) {
                    AssistantRow(
                        conversation: conv, avatar: assistant?.avatar,
                        draft: appState.draftStore.draftPreview(for: conv.id))
                }
                .gookoListRow()
                .listRowInsets(AssistantRow.insets)
                .swipeActions(edge: .leading, allowsFullSwipe: true) {
                    if conv.unread && isConnected {
                        Button {
                            UIImpactFeedbackGenerator(style: .light).impactOccurred()
                            appState.markRead(conversation: conv.id)
                        } label: {
                            Label(L10n.t("home.markRead"), icon: .bubbleCheck)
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
                        .foregroundStyle(.muted)
                }
                .gookoListRow()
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
                .gookoLinedRow()
                .swipeActions(edge: .leading, allowsFullSwipe: true) {
                    let unread = item.unreadTaskIds
                    if !unread.isEmpty && isConnected {
                        Button {
                            UIImpactFeedbackGenerator(style: .light).impactOccurred()
                            appState.markAllRead(conversations: unread)
                        } label: {
                            Label(L10n.t("home.markRead"), icon: .bubbleCheck)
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
            Label(appState.connectionStatus.displayLabel, icon: .exclamationTriangleFill)
                .font(GookoFont.secondarySemibold)
                .foregroundStyle(AlertTone.unpaired.ink)
            Text(L10n.t("home.terminalBanner"))
                .font(GookoFont.meta)
                .foregroundStyle(.muted)
            PillButton(title: L10n.t("home.repairAction"), look: .ink, action: onOpenSettings)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(
            AlertTone.unpaired.color.opacity(0.1), in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
    }

    private var statusLine: String? {
        switch appState.presentedStatus {
        case .offline: L10n.t("status.waitingNetwork")
        case .connecting: L10n.t("status.connecting")
        default: nil
        }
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
    /// The assistants as Home lists them: in the order the person gave them. While they gave none, their Gooko first, then
    /// the rest by latest activity.
    var homeAssistants: [ConversationInfo] {
        filter { conv in
            conv.setup != "archived" && (conv.kind == "main" || conv.kind == "assistant")
        }
        .sorted { lhs, rhs in
            if lhs.kind == "main" { return true }
            if rhs.kind == "main" { return false }
            return lhs.updatedAt > rhs.updatedAt
        }
        .inPlace
    }

    /// The assistants where the person put them (`place`); as they are while none was moved.
    var inPlace: [ConversationInfo] {
        guard contains(where: { $0.place != nil }) else { return self }
        return sorted { ($0.place ?? .infinity) < ($1.place ?? .infinity) }
    }
}

/// An assistant on Home: its picture, its name and when it last said something over one line of that, and its mark.
struct AssistantRow: View {
    let conversation: ConversationInfo
    let avatar: AvatarSpec?
    let draft: String?
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    /// In the bar of its chat too (`ChatAssistantTitle`).
    static let pictureSize: CGFloat = 54
    static let insets = EdgeInsets(top: 10, leading: PageMetrics.margin, bottom: 10, trailing: PageMetrics.margin)

    var body: some View {
        HStack(spacing: 12) {
            AssistantAvatar(conversation: conversation, spec: avatar)
                .frame(width: Self.pictureSize, height: Self.pictureSize)
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(conversation.title)
                        .font(GookoFont.bodySemibold)
                        .foregroundStyle(.primary)
                    // At the sizes for accessibility it would leave no room for the name.
                    if conversation.preview != nil, !dynamicTypeSize.isAccessibilitySize {
                        RelativeTimeText(millis: conversation.updatedAt)
                            .font(GookoFont.meta)
                            .foregroundStyle(.muted)
                            .fixedSize()
                    }
                }
                preview
                    .font(GookoFont.secondary)
                    .foregroundStyle(.muted)
            }
            .lineLimit(1)
            Spacer(minLength: 0)
            if let mark = conversation.shownMark { RowMarkView(mark: mark, alignment: .trailing) }
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityValue(conversation.shownMark?.word ?? "")
    }

    private var preview: Text {
        if let draft, !draft.isEmpty {
            let tag: Text = Text(L10n.t("home.draftTag")).foregroundStyle(.primary)
            return Text("\(tag)\(draft)")
        }
        // Nothing said yet: an empty line, so the row is as tall as the others.
        return Text(conversation.preview ?? (conversation.running ? L10n.t("home.running") : " "))
    }
}
