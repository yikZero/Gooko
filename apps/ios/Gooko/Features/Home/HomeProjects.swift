import SwiftUI

/// A project as the tasks by project list it (the map): its open tasks in the server's order (`TaskMap`), those set aside
/// apart. Every project, those with something that waits on the person first, then the most recently active, and empty ones
/// by name. What is in none, "No project", comes last of those that wait or last of all.
struct HomeProjectItem: Identifiable, Equatable {
    let id: String
    let title: String
    /// False for "No project".
    let isProject: Bool
    /// Open tasks not set aside, in the server's order.
    let tasks: [TaskInfo]
    /// Set aside, collected at the end of its page.
    let parked: [TaskInfo]
    /// Its tasks that have something unread.
    let unreadTaskIds: [String]

    /// One of its tasks waits on the person.
    var isWaiting: Bool { tasks.contains { TaskInbox.Zone($0) == .waiting } }
    var count: Int { tasks.count + parked.count }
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
        let all = items + (loose.count > 0 ? [loose] : [])
        return all.filter(\.isWaiting) + all.filter { !$0.isWaiting }
    }

    /// The project's page a task is on, or "No project".
    static func routeId(project: String?, projects: [String]) -> String {
        guard let project, projects.contains(project) else { return TaskMap.noProjectId }
        return project
    }
}

extension HomeProjectItem {
    /// What goes on in it, in words, what needs the person first; else how many tasks are open or set aside.
    var line: String {
        func count(_ zone: TaskInbox.Zone) -> Int { tasks.filter { TaskInbox.Zone($0) == zone }.count }
        var says: [String] = []
        let waiting = count(.waiting), finished = count(.finished), news = count(.news)
        let running = TaskInbox.running(tasks).count
        if waiting > 0 { says.append(L10n.plural("home.project.waiting", count: waiting)) }
        if finished > 0 { says.append(L10n.plural("home.project.finished", count: finished)) }
        if running > 0 { says.append(L10n.plural("home.project.running", count: running)) }
        if news > 0 { says.append(L10n.plural("home.project.news", count: news)) }
        if !says.isEmpty { return says.joined(separator: L10n.t("tool.pairSeparator")) }
        if !tasks.isEmpty { return L10n.plural("home.project.open", count: tasks.count) }
        return parked.isEmpty
            ? L10n.t("home.project.empty") : L10n.plural("home.project.parked", count: parked.count)
    }
}

/// A project in a list: its icon, and its name over what goes on in it.
struct HomeProjectRow: View {
    let item: HomeProjectItem

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: GookoList.markGap) {
            // "No project" is not a folder: loose things, stacked.
            ListRowIcon(icon: item.isProject ? .folder1 : .layersTwo)
            ListRowText(title: item.title, line: item.line)
            Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}
