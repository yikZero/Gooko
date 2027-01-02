import SwiftUI

/// The words of a task. The server decides what its row says (`TaskInfo.row`, `TaskInfo.word`: src/shared/task-view.ts);
/// this puts its keys into words and the line together, the one place that does.
enum TaskText {
    /// Where a task stands, in a few words: what a screen reader says of its row. `listName`: the assistant whose list it
    /// is on (a result handed back goes to it).
    static func word(_ task: TaskInfo, listName: String) -> String {
        word(task.word ?? TaskWord(rawValue: task.reason.rawValue) ?? .unknown, listName: listName)
    }

    static func word(_ word: TaskWord, listName: String) -> String {
        switch word {
        case .question: L10n.t("tasks.reason.question")
        case .failed: L10n.t("tasks.reason.failed")
        case .todo: L10n.t("tasks.reason.todo")
        case .ready: L10n.t("tasks.reason.ready")
        case .woke: L10n.t("tasks.reason.woke")
        case .reply: L10n.t("tasks.reason.reply")
        case .running: L10n.t("tasks.reason.running")
        case .parked: L10n.t("tasks.reason.parked")
        case .idle: L10n.t("tasks.reason.idle")
        case .done: L10n.t("tasks.reason.done")
        case .queued: L10n.t("tasks.state.queued")
        case .preparing: L10n.t("tasks.state.preparing")
        case .jobs: L10n.t("tasks.state.jobs")
        case .checks: L10n.t("tasks.state.checks")
        case .watching: L10n.t("tasks.state.watching")
        case .pr: L10n.t("tasks.state.pr")
        case .handingBack: L10n.t("tasks.state.handingBack", listName)
        case .unknown: ""
        }
    }

    /// What its mark says: why it needs the person, or what keeps it busy, where the task says that itself.
    static func markWord(_ task: TaskInfo, listName: String) -> String? {
        task.attention == .blocked || task.attention == .running
            ? task.mark.map { _ in word(task, listName: listName) } : task.mark?.word
    }

    /// The line under a task's title: its word, its line or both; and what stands at its end: until when it is set aside,
    /// when its follow-up looks next, or how long it has waited for a command. `heading`: the word its list says over all
    /// of its rows.
    static func line(
        _ task: TaskInfo, listName: String, heading: TaskWord? = nil, now: Date = Date()
    ) -> (says: String, when: String) {
        guard let row = task.row else { return (task.line ?? "", "") }
        let word = row.word.flatMap { $0 == heading ? nil : self.word($0, listName: listName) } ?? ""
        let line = row.line ?? ""
        let says = word.isEmpty || line.isEmpty ? word + line : L10n.t("tasks.reason.withLine", word, line)
        let when =
            row.until.map { L10n.t("tasks.parkedUntil", time($0, now: now)) }
            ?? row.next.map { L10n.t("tasks.nextCheck", time($0, now: now)) }
            ?? row.since.map { minutes(since: $0, now: now) } ?? ""
        return says.isEmpty ? (when, "") : (says, when)
    }

    /// How long something has gone on since (ms), in whole minutes; empty within the first.
    private static func minutes(since: Double, now: Date) -> String {
        let minutes = Int(now.timeIntervalSince1970 - since / 1000) / 60
        return minutes < 1 ? "" : MessageParser.formatTurnDuration(minutes * 60_000)
    }

    /// A moment (ms) as a row says it: the time alone today, else the day and the time; the year only when it is another
    /// one.
    static func time(_ ms: Double, now: Date = Date()) -> String {
        let date = Date(timeIntervalSince1970: ms / 1000)
        let calendar = TaskDate.gregorianCalendar()
        let clock = Date.FormatStyle.dateTime.hour().minute().locale(L10n.currentLocale)
        if calendar.isDate(date, inSameDayAs: now) { return date.formatted(clock) }
        let day = clock.month(.abbreviated).day()
        return date.formatted(calendar.isDate(date, equalTo: now, toGranularity: .year) ? day : day.year())
    }

    static func shelfTitle(_ shelf: TaskInbox.Shelf) -> String {
        switch shelf {
        case .quiet: L10n.t("tasks.shelf.quiet")
        case .parked: L10n.t("tasks.shelf.parked")
        case .done: L10n.t("tasks.shelf.done")
        }
    }

    static func zoneTitle(_ zone: TaskInbox.Zone) -> String {
        switch zone {
        case .waiting: L10n.t("tasks.section.waiting")
        case .finished: L10n.t("tasks.section.finished")
        case .news: L10n.t("tasks.section.news")
        }
    }

    static func span(_ span: TaskDone.Span) -> String {
        switch span {
        case .today: L10n.t("tasks.done.today")
        case .yesterday: L10n.t("tasks.done.yesterday")
        case .week: L10n.t("tasks.done.week")
        case .month: L10n.t("tasks.done.month")
        case .earlier: L10n.t("tasks.done.earlier")
        }
    }

    /// Whether a link is one to open: a web address, nothing else a model could have written there.
    static func webLink(_ link: String?) -> URL? {
        guard let link, let url = URL(string: link), ["http", "https"].contains(url.scheme?.lowercased() ?? "") else {
            return nil
        }
        return url
    }
}

/// Every open task of the person, by where it stands (what to do now) or by project (how each one is); which of the two is
/// kept on this iPhone. A task is in one place in either: by project it is in its project's page, and the projects with
/// something that waits on the person come first. At the end a row each for what is in none of the rows above.
struct TasksView: View {
    enum Grouping: String { case status, project }

    @Bindable var appState: AppState
    @AppStorage("tasks.grouping") private var grouping: Grouping = .status

    @State private var desk = TaskDesk()
    /// The sections opened past their first few.
    @State private var opened: Set<String> = []
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let tasks = appState.tasks
        let isEmpty = !tasks.contains { !$0.isDone }
        let projects = grouping == .project ? projectItems(tasks) : []

        List {
            if isEmpty {
                empty.listRowSeparator(.hidden)
            } else if grouping == .status {
                byStatus(tasks)
            } else {
                byProject(projects)
            }
            shelves(tasks)
        }
        .gookoList()
        .slidingRows(
            Rows(
                tasks: TaskInbox.places(tasks), projects: projects.map(\.id),
                hasSuggestions: !appState.suggestions.isEmpty),
            of: Page(isKnown: appState.board.known, grouping: grouping)
        )
        .pullToRefresh { await appState.refresh() }
        .onAppear { appState.showInbox(true) }
        .onDisappear { appState.showInbox(false) }
        .navigationTitle(L10n.t("tasks.title"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                NavigationLink(value: HomeRoute.search()) {
                    Image(icon: .magnifyingGlass)
                }
                .accessibilityLabel(L10n.t("common.search"))
                if !isEmpty { groupingMenu }
            }
        }
        .taskDesk(desk, appState: appState)
    }

    private struct Rows: Equatable {
        let tasks: [TaskInbox.Place]
        let projects: [String]
        let hasSuggestions: Bool
    }

    private struct Page: Equatable {
        let isKnown: Bool
        let grouping: Grouping
    }

    private var groupingMenu: some View {
        Menu {
            Picker(L10n.t("tasks.group"), selection: $grouping) {
                Text(L10n.t("tasks.group.status")).tag(Grouping.status)
                Text(L10n.t("tasks.group.project")).tag(Grouping.project)
            }
            .pickerStyle(.inline)
        } label: {
            Image(icon: .groupLines)
        }
        .accessibilityLabel(L10n.t("tasks.group"))
    }

    /// A row, not over the list: what is done is still there to go to.
    @ViewBuilder
    private var empty: some View {
        if appState.presentedStatus == .connected {
            ContentUnavailableView(
                L10n.t("home.project.empty"), icon: .checkCircle2, description: Text(L10n.t("tasks.emptyHint")))
        } else {
            ContentUnavailableView(L10n.t("home.empty.connecting"), icon: .liveFull)
        }
    }

    // MARK: By where they stand

    @ViewBuilder
    private func byStatus(_ tasks: [TaskInfo]) -> some View {
        let sections = TaskInbox.sections(tasks)
        let running = TaskInbox.running(tasks)
        ForEach(sections, id: \.zone) { section in
            group(
                TaskText.zoneTitle(section.zone), id: section.zone.rawValue, tasks: section.tasks,
                // Whatever waits on the person is there without asking.
                isCut: section.zone != .waiting, isFirst: section.zone == sections.first?.zone,
                heading: section.zone == .news ? .reply : nil)
        }
        if !running.isEmpty {
            group(
                TaskText.word(.running, listName: ""), id: "running", tasks: running, isCut: true,
                isFirst: sections.isEmpty, heading: .running)
        }
        if sections.isEmpty && running.isEmpty {
            ContentUnavailableView(L10n.t("tasks.inboxEmpty"), icon: .checkCircle2)
                .listRowSeparator(.hidden)
        }
    }

    // MARK: By project

    private func projectItems(_ tasks: [TaskInfo]) -> [HomeProjectItem] {
        HomeProjectItem.build(
            projects: appState.projects.map { ($0.id, $0.title) }, tasks: tasks,
            conversations: appState.conversations, noProjectTitle: L10n.t("home.noProject"))
    }

    @ViewBuilder
    private func byProject(_ projects: [HomeProjectItem]) -> some View {
        let isConnected = appState.connectionStatus == .connected
        Section {
            ForEach(projects) { item in
                NavigationLink(value: HomeRoute.project(item.id)) { HomeProjectRow(item: item) }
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
        }
        .gookoListSection(isFirst: true)
    }

    // MARK: Parts

    /// `isCut`: only the first few of many until the rest is asked for.
    private func group(
        _ title: String, id: String, tasks: [TaskInfo], isCut: Bool, isFirst: Bool, heading: TaskWord? = nil
    ) -> some View {
        let shown = isCut && !opened.contains(id) ? TaskInbox.firstFew(tasks) : tasks
        return Section {
            TaskRows(
                tasks: shown, appState: appState, desk: desk, filed: appState.filedUnder, heading: heading)
            if shown.count < tasks.count { moreRow(tasks.count - shown.count, of: id) }
        } header: {
            gookoListHeader(title)
        }
        .gookoListSection(isFirst: isFirst)
    }

    private func moreRow(_ count: Int, of id: String) -> some View {
        Button {
            withAnimation(reduceMotion ? nil : GookoList.slide) { _ = opened.insert(id) }
        } label: {
            HStack(spacing: GookoList.markGap) {
                ListRowIcon(icon: .chevronDownMedium)
                Text(L10n.plural("tasks.more", count: count))
                    .font(GookoFont.body)
                    .foregroundStyle(.muted)
                Spacer(minLength: 0)
            }
            .contentShape(Rectangle())
        }
        .gookoLinedRow()
    }

    /// What needs nothing now. What is done is always there: nobody here knows whether there is any (`DoneTasksList`), and
    /// how many there ever were says nothing.
    private func shelves(_ tasks: [TaskInfo]) -> some View {
        Section {
            Color.clear.frame(height: 24)
                .listRowInsets(EdgeInsets())
                .listRowSeparator(.hidden)
                .accessibilityHidden(true)
            // By project, what is open or set aside is in its own and only there.
            if grouping == .status { shelfRow(.quiet, icon: .circleDashed, count: TaskInbox.quiet(tasks).count) }
            if !appState.suggestions.isEmpty {
                row(L10n.t("tasks.section.asked"), icon: .play, count: appState.suggestions.count, opens: .toStart)
            }
            if grouping == .status { shelfRow(.parked, icon: .clock, count: TaskInbox.parked(tasks).count) }
            row(TaskText.shelfTitle(.done), icon: .checkCircle2, count: 0, opens: .tasks(.done))
        }
        .listSectionSeparator(.hidden)
    }

    @ViewBuilder
    private func shelfRow(_ shelf: TaskInbox.Shelf, icon: AppIcon, count: Int) -> some View {
        if count > 0 { row(TaskText.shelfTitle(shelf), icon: icon, count: count, opens: .tasks(shelf)) }
    }

    private func row(_ title: String, icon: AppIcon, count: Int, opens route: HomeRoute) -> some View {
        NavigationLink(value: route) {
            HStack(spacing: GookoList.markGap) {
                ListRowIcon(icon: icon)
                Text(title)
                    .font(GookoFont.body)
                    .foregroundStyle(.primary)
                Spacer(minLength: 0)
                if count > 0 {
                    Text(verbatim: "\(count)")
                        .font(GookoFont.bodyDigits)
                        .foregroundStyle(.muted)
                }
            }
        }
        .gookoLinedRow()
    }
}

/// What waits to be started, a page behind the tasks: what the person asked to have noted, then what a scheduled task or
/// an assistant suggests.
struct ToStartView: View {
    @Bindable var appState: AppState
    let onOpen: (HomeRoute) -> Void

    @State private var desk = TaskDesk()
    @State private var detail: SuggestionInfo?

    var body: some View {
        let noted = appState.suggestions.filter { $0.asked == true }
        let suggested = appState.suggestions.filter { $0.asked != true }
        List {
            if !noted.isEmpty { section(L10n.t("tasks.section.noted"), noted, isFirst: true) }
            if !suggested.isEmpty { section(L10n.t("tasks.section.suggestions"), suggested, isFirst: noted.isEmpty) }
        }
        .gookoList()
        .overlay {
            if appState.suggestions.isEmpty {
                ContentUnavailableView(L10n.t("tasks.toStartEmpty"), icon: .checkCircle2)
            }
        }
        .slidingRows([noted.map(\.id), suggested.map(\.id)], of: appState.board.known)
        .pullToRefresh { await appState.refresh() }
        .navigationTitle(L10n.t("tasks.section.asked"))
        .navigationBarTitleDisplayMode(.inline)
        .taskDesk(desk, appState: appState)
        .sheet(item: $detail) { suggestion in
            SuggestionDetailSheet(appState: appState, opened: suggestion, onOpen: onOpen)
        }
    }

    private func section(_ title: String, _ suggestions: [SuggestionInfo], isFirst: Bool) -> some View {
        SuggestionsSection(
            title: title, suggestions: suggestions, appState: appState, desk: desk, onDetail: { detail = $0 },
            onOpen: onOpen
        )
        .gookoListSection(isFirst: isFirst)
    }
}

/// What is open and quiet, set aside or done, a page each behind the tasks.
struct TaskShelfView: View {
    @Bindable var appState: AppState
    let shelf: TaskInbox.Shelf
    @State private var desk = TaskDesk()

    var body: some View {
        Group {
            if shelf == .done {
                DoneTasksList(appState: appState, desk: desk)
            } else {
                let tasks = TaskInbox.on(shelf, appState.tasks)
                List {
                    TaskRows(
                        tasks: tasks, appState: appState, desk: desk, filed: appState.filedUnder
                    )
                    .listSectionSeparator(.hidden)
                }
                .gookoList()
                .overlay {
                    if tasks.isEmpty {
                        if shelf == .quiet {
                            ContentUnavailableView(L10n.t("tasks.quietEmpty"), icon: .checkCircle2)
                        } else {
                            ContentUnavailableView(L10n.t("tasks.parkedEmpty"), icon: .sleep)
                        }
                    }
                }
                .slidingRows(tasks.map(\.id), of: appState.board.known)
                .pullToRefresh { await appState.refresh() }
            }
        }
        .navigationTitle(TaskText.shelfTitle(shelf))
        .navigationBarTitleDisplayMode(.inline)
        .taskDesk(desk, appState: appState)
    }
}

/// Everything that is done, the most recently finished first, by when: a page at a time as it is scrolled to. Until the
/// first page is here (or offline) it shows the last days', which come with the tasks.
private struct DoneTasksList: View {
    let appState: AppState
    let desk: TaskDesk

    @State private var pages: [TaskInfo] = []
    /// Whether there is more to ask for: until the first page has said, there may be.
    @State private var more = true
    @State private var loading: Task<Void, Never>?
    @State private var failed = false
    /// How many answers came: a new last row for each, so it appears (and asks) again while it is still on screen.
    @State private var answers = 0

    var body: some View {
        let groups = TaskDone.groups(pages: pages, live: appState.tasks)
        let isConnected = appState.connectionStatus == .connected
        List {
            ForEach(groups) { group in
                Section {
                    TaskRows(
                        tasks: group.tasks, appState: appState, desk: desk, filed: appState.filedUnder)
                } header: {
                    gookoListHeader(TaskText.span(group.span))
                }
                .gookoListSection(isFirst: group.id == groups.first?.id)
            }
            // Once the first page is here: only then is there a place to go on from.
            if more && isConnected && (answers > 0 || (failed && !groups.isEmpty)) {
                Group {
                    if failed {
                        LoadRetryRow { Task { await load() } }
                    } else {
                        ProgressView()
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .id(answers)
                            .onAppear { Task { await load() } }
                    }
                }
                .listRowSeparator(.hidden)
            }
        }
        .gookoList()
        .overlay {
            if groups.isEmpty {
                if !more {
                    ContentUnavailableView(L10n.t("tasks.doneEmpty"), icon: .checkCircle2)
                } else if appState.presentedStatus == .offline {
                    ContentUnavailableView(L10n.t("common.offline"), icon: .wifiOff)
                } else if failed {
                    ContentUnavailableView {
                        Label(L10n.t("tasks.done.failed"), icon: .exclamationCircle)
                    } actions: {
                        Button(L10n.t("common.retry")) { Task { await load(fromStart: true) } }
                    }
                } else {
                    ProgressView()
                }
            }
        }
        // A page that comes in is there, above and below what is being read.
        .slidingRows(groups.map { $0.tasks.map(\.id) }, of: Page(isKnown: appState.board.known, answers: answers))
        // From the start on every connection, and on the way back from a task: what was finished meanwhile.
        .task(id: isConnected) { if isConnected { await load(fromStart: true) } }
        .pullToRefresh {
            await appState.refresh()
            await load(fromStart: true)
        }
        // The server says nothing of an older one that is only called something else.
        .onChange(of: appState.board.lastRename) { _, renamed in
            guard let renamed, let at = pages.firstIndex(where: { $0.id == renamed.id }) else { return }
            pages[at].title = renamed.title
        }
    }

    private struct Page: Equatable {
        let isKnown: Bool
        let answers: Int
    }

    /// The next page, or the first one again (after what is on its way: the last to answer would win).
    private func load(fromStart: Bool = false) async {
        if fromStart { await loading?.value } else if loading != nil { return }
        let task = Task { await ask(fromStart: fromStart) }
        loading = task
        await task.value
        if loading == task { loading = nil }
    }

    private func ask(fromStart: Bool) async {
        failed = false
        var params: [String: JSONValue] = ["limit": .number(50)]
        if !fromStart, let last = pages.last, let doneAt = last.doneAt {
            params["after"] = .object(["doneAt": .number(doneAt), "id": .string(last.id)])
        }
        do {
            let page = try await appState.fetch(TaskDone.Page.self, method: .tasksHistoryList, params: params)
            (pages, more) =
                fromStart ? TaskDone.refreshed(pages, more: more, first: page) : (pages + page.tasks, page.more)
            answers += 1
        } catch {
            failed = true
        }
    }
}

extension AppState {
    /// Where a task's row is filed: its project, else the assistant whose list it is on (unless the person's Gooko).
    func filedUnder(_ task: TaskInfo) -> String? { filedUnder(project: task.project, list: task.list) }

    func filedUnder(project: String?, list: String) -> String? {
        projects.first { $0.id == project }?.title ?? (list != homeConversationId ? taskListName(list) : nil)
    }
}

extension RowMark {
    /// What it says, on a row that is no task of its own.
    var word: String {
        switch self {
        case .needs: TaskText.word(.question, listName: "")
        case .running: TaskText.word(.running, listName: "")
        case .new: TaskText.word(.reply, listName: "")
        case .unknown: ""
        }
    }
}

/// A task in a list: its title over one line of what there is to say of it, and its mark. When it was finished shows on
/// what is done, where that is the order; elsewhere the order says enough.
struct TaskRow: View {
    let task: TaskInfo
    /// What there is to say of it, else where it is filed.
    var line = ""
    /// Until when it is set aside, or how long it has waited.
    var when = ""
    var pr: PrTone?

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: GookoList.markGap) {
            // In the middle of the title's line.
            ListRowMark(mark: task.mark)
            ListRowText(title: task.title, line: line, end: when, isDone: task.isDone, pr: pr)
                .frame(maxWidth: .infinity, alignment: .leading)
            if task.isDone, let at = task.doneAt {
                RelativeTimeText(millis: at)
                    .font(GookoFont.metaDigits)
                    .foregroundStyle(.muted)
                    .fixedSize()
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
    }
}
