import SwiftUI

/// Home's second level: the open tasks in one project, or in none, in the map's order (what has stopped on the person
/// first, the same as the desktop's folder); those set aside collected at the end under one row that opens them.
struct ProjectSessionsView: View {
    @Bindable var appState: AppState
    let projectId: String

    @Environment(\.openNewTask) private var openNewTask
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var desk = TaskDesk()
    @State private var showParked = false

    var body: some View {
        let project = appState.projects.first { $0.id == projectId }
        let title = project?.title ?? (projectId == TaskMap.noProjectId ? L10n.t("home.noProject") : projectId)
        let item =
            HomeProjectItem.build(
                projects: appState.projects.map { ($0.id, $0.title) }, tasks: appState.tasks,
                conversations: appState.conversations, noProjectTitle: title
            ).first { $0.id == projectId }
            ?? HomeProjectItem(
                id: projectId, title: title, isProject: project != nil, tasks: [], parked: [], unreadTaskIds: [])

        List {
            if !item.tasks.isEmpty {
                Section {
                    TaskRows(
                        tasks: item.tasks, appState: appState, desk: desk, filed: filed)
                }
                .listSectionSeparator(.hidden)
            }
            if !item.parked.isEmpty {
                Section {
                    Button {
                        if reduceMotion {
                            showParked.toggle()
                        } else {
                            withAnimation(.snappy(duration: 0.22)) { showParked.toggle() }
                        }
                    } label: {
                        HStack(spacing: GookoList.markGap) {
                            ListRowIcon(systemImage: "clock")
                            Text(L10n.plural("home.project.parked", count: item.parked.count))
                                .font(GookoFont.row)
                                .foregroundStyle(.secondary)
                            Spacer(minLength: 4)
                            Image(systemName: showParked ? "chevron.down" : "chevron.right")
                                .font(GookoFont.badgeSemibold)
                                .foregroundStyle(Color(uiColor: .tertiaryLabel))
                                .accessibilityHidden(true)
                        }
                    }
                    .gookoLinedRow()
                    if showParked {
                        TaskRows(
                            tasks: item.parked, appState: appState, desk: desk, filed: filed)
                    }
                }
                .listSectionSeparator(.hidden)
            }
        }
        .gookoList()
        .overlay {
            if item.count == 0 {
                ContentUnavailableView(L10n.t("home.project.empty"), systemImage: "folder")
            }
        }
        .refreshable { await appState.refresh() }
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                if !item.unreadTaskIds.isEmpty {
                    Button {
                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                        appState.markAllRead(conversations: item.unreadTaskIds)
                    } label: {
                        Image(systemName: "text.badge.checkmark")
                    }
                    .disabled(appState.connectionStatus != .connected)
                    .accessibilityLabel(L10n.t("home.markAllRead"))
                }
                Button {
                    openNewTask(NewTaskSeed(project: project?.id))
                } label: {
                    Image(systemName: "plus")
                }
                .accessibilityLabel(L10n.t("tasks.new"))
            }
        }
        .taskDesk(desk, appState: appState)
    }

    /// In "No project", which assistant a task waits with when it is not the person's Gooko; a project page needs none.
    private func filed(_ task: TaskInfo) -> String? {
        guard projectId == TaskMap.noProjectId, task.list != appState.homeConversationId else { return nil }
        return appState.taskListName(task.list)
    }
}
