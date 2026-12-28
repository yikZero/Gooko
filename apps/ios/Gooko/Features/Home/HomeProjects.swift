import SwiftUI

/// A project as Home lists it (the first of two levels, the map): its open
/// tasks in the server's order (`TaskMap`), those set aside apart. Every project, the most recently active first (as the
/// assistants above); empty ones after them by name; what is in none comes last, as "No project".
struct HomeProjectItem: Identifiable, Equatable {
    let id: String
    let title: String
    /// False for "No project".
    let isProject: Bool
    /// Open tasks not set aside, in the server's order: the first is the one its row speaks for.
    let tasks: [TaskInfo]
    /// Set aside, collected at the end of its page.
    let parked: [TaskInfo]
    /// Its tasks that have something unread.
    let unreadTaskIds: [String]

    var count: Int { tasks.count + parked.count }
    /// The task that most needs the person, if any is not set aside.
    var lead: TaskInfo? { tasks.first }
    /// At the end of its row: what its tasks ask for.
    var mark: RowMark? { RowMark.of(tasks.map(\.mark)) }
    /// When any of its tasks last changed (ms); 0 without one. Those set aside do not count: they are out of the way.
    var updatedAt: Double { tasks.map(\.updatedAt).max() ?? 0 }

    /// `projects`: id and title of each configured project. `noProjectTitle`: what "No project" is called.
    static func build(
        projects: [(id: String, title: String)], tasks: [TaskInfo], conversations: [ConversationInfo],
        noProjectTitle: String
    ) -> [HomeProjectItem] {
        let known = projects.map(\.id)
        let open = tasks.filter { !$0.isDone }
        let unread = Set(conversations.filter { $0.unread && $0.setup != "archived" }.map(\.id))
        func item(id: String, title: String, isProject: Bool) -> HomeProjectItem {
            let mine = open.filter { routeId(project: $0.project, projects: known) == id }
            return HomeProjectItem(
                id: id, title: title, isProject: isProject,
                tasks: TaskMap.open(mine),
                parked: TaskInbox.parked(mine),
                unreadTaskIds: mine.map(\.id).filter { unread.contains($0) })
        }
        let items = projects.map { item(id: $0.id, title: $0.title, isProject: true) }
            .sorted { lhs, rhs in
                if lhs.updatedAt != rhs.updatedAt { return lhs.updatedAt > rhs.updatedAt }
                return lhs.title.localizedStandardCompare(rhs.title) == .orderedAscending
            }
        let loose = item(id: TaskMap.noProjectId, title: noProjectTitle, isProject: false)
        return items + (loose.count > 0 ? [loose] : [])
    }

    /// Where a task or a session lives on Home: its project's page, or "No project".
    static func routeId(project: String?, projects: [String]) -> String {
        guard let project, projects.contains(project) else { return TaskMap.noProjectId }
        return project
    }
}

/// A project on Home: an icon, its name and its mark. What is in it shows inside.
struct HomeProjectRow: View {
    let item: HomeProjectItem
    /// The assistant whose list the task it speaks for is on.
    let listName: String

    var body: some View {
        HStack(spacing: AssistantRow.avatarGap) {
            // "No project" is not the inbox (a tray): loose things, stacked.
            Image(systemName: item.isProject ? "folder" : "rectangle.stack")
                .font(GookoFont.body)
                .imageScale(.large)
                .foregroundStyle(.secondary)
                // In the column of pictures, which stay as large as they are.
                .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                .frame(width: AssistantRow.avatarSize)
                .accessibilityHidden(true)
            Text(item.title)
                .font(GookoFont.body)
                .foregroundStyle(.primary)
                .lineLimit(1)
            Spacer(minLength: 0)
            if let mark = item.mark { RowMarkView(mark: mark) }
        }
        .contentShape(Rectangle())
        // The mark is drawn only: what it says, or where the task the row speaks for stands, is said.
        .accessibilityValue(item.mark?.word ?? item.lead.map { TaskText.word($0, listName: listName) } ?? "")
    }
}
