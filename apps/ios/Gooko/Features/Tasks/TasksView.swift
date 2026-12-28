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

    /// The line under a task's title: its word, its line or both, then until when it is set aside, when its follow-up
    /// looks next, or how long it has waited for a command.
    static func line(_ task: TaskInfo, listName: String, now: Date = Date()) -> String {
        guard let row = task.row else { return task.line ?? "" }
        let word = row.word.map { self.word($0, listName: listName) } ?? ""
        let line = row.line ?? ""
        let says = word.isEmpty || line.isEmpty ? word + line : L10n.t("tasks.reason.withLine", word, line)
        let when =
            row.until.map { L10n.t("tasks.parkedUntil", time($0, now: now)) }
            ?? row.next.map { L10n.t("tasks.nextCheck", time($0, now: now)) }
            ?? row.since.map { minutes(since: $0, now: now) } ?? ""
        return [says, when].filter { !$0.isEmpty }.joined(separator: " · ")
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
        case .running: L10n.t("tasks.shelf.running")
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

/// The inbox: what waits on the person, most pressing first, what is finished and only to be looked at, new replies,
/// then what waits to be started: what they asked to have noted, and the suggestions. The rest needs nothing from them:
/// a row each at the end leads to what is running, set aside and done (`TaskShelfView`). Nothing here has a mark, as
/// all of it asks for them; the line under a title says why, in the color of its `AlertTone` when the task has stopped
/// on them.
struct TasksView: View {
    @Bindable var appState: AppState
    let onOpen: (HomeRoute) -> Void

    @State private var desk = TaskDesk()
    @State private var suggestionDetail: SuggestionInfo?
    @State private var showAllSuggestions = false

    var body: some View {
        let tasks = appState.tasks
        let sections = TaskInbox.sections(tasks)
        let asked = appState.suggestions.filter { $0.asked == true }
        let suggested = appState.suggestions.filter { $0.asked != true }
        let shownSuggestions = showAllSuggestions ? suggested : Array(suggested.prefix(TaskInbox.suggestionsShown))
        // What is done is always there to go to: its page asks for all of it, the list has only the last days'.
        let shelves = TaskInbox.Shelf.allCases.map { ($0, TaskInbox.on($0, tasks).count) }
            .filter { $0.0 == .done || $0.1 > 0 }

        List {
            ForEach(sections, id: \.zone) { section in
                Section {
                    TaskRows(
                        tasks: section.tasks, appState: appState, desk: desk, filed: appState.filedUnder, marked: false,
                        onOpen: onOpen)
                } header: {
                    // Only where there is more than one kind of thing to tell apart.
                    if sections.count > 1 || !appState.suggestions.isEmpty {
                        gookoListHeader(TaskText.zoneTitle(section.zone))
                    }
                }
                .listSectionSeparator(.hidden)
            }
            if sections.isEmpty && appState.suggestions.isEmpty {
                // A row, not over the list: what is running or set aside is still there to go to.
                ContentUnavailableView {
                    Label(L10n.t("tasks.inboxEmpty"), systemImage: "checkmark.circle")
                } description: {
                    Text(L10n.t("tasks.inboxEmptyHint"))
                }
                .listRowSeparator(.hidden)
            }
            if !asked.isEmpty {
                SuggestionsSection(
                    title: L10n.t("tasks.section.asked"), suggestions: asked, appState: appState, desk: desk,
                    onDetail: { suggestionDetail = $0 }, onOpen: onOpen)
            }
            if !suggested.isEmpty {
                SuggestionsSection(
                    title: L10n.t("tasks.section.suggestions"), suggestions: shownSuggestions,
                    hidden: suggested.count - shownSuggestions.count, appState: appState, desk: desk,
                    onShowAll: { showAllSuggestions = true }, onDetail: { suggestionDetail = $0 }, onOpen: onOpen)
            }
            Section {
                ForEach(shelves, id: \.0) { shelf, count in
                    NavigationLink(value: HomeRoute.tasks(shelf)) {
                        HStack(spacing: 8) {
                            Text(TaskText.shelfTitle(shelf)).font(GookoFont.body)
                            Spacer(minLength: 4)
                            // How many were ever done says nothing.
                            if shelf != .done {
                                Text(verbatim: "\(count)")
                                    .font(GookoFont.secondary)
                                    .monospacedDigit()
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }
                    .gookoListRow()
                }
            } header: {
                gookoListHeader(L10n.t("tasks.section.other"))
            }
            .listSectionSeparator(.hidden)
        }
        .listStyle(.plain)
        .listSectionSpacing(.compact)
        .refreshable { await appState.refresh() }
        .onAppear { appState.showInbox(true) }
        .onDisappear { appState.showInbox(false) }
        .navigationTitle(L10n.t("home.inbox"))
        .toolbarTitleDisplayMode(.inlineLarge)
        .taskDesk(desk, appState: appState)
        .sheet(item: $suggestionDetail) { suggestion in
            SuggestionDetailSheet(appState: appState, opened: suggestion, onOpen: onOpen)
        }
    }
}

/// What is running, set aside or done, a page each behind the inbox.
struct TaskShelfView: View {
    @Bindable var appState: AppState
    let shelf: TaskInbox.Shelf
    let onOpen: (HomeRoute) -> Void
    @State private var desk = TaskDesk()

    var body: some View {
        Group {
            if shelf == .done {
                DoneTasksList(appState: appState, desk: desk, onOpen: onOpen)
            } else {
                let tasks = TaskInbox.on(shelf, appState.tasks)
                List {
                    TaskRows(
                        tasks: tasks, appState: appState, desk: desk, filed: appState.filedUnder, marked: false,
                        onOpen: onOpen
                    )
                    .listSectionSeparator(.hidden)
                }
                .listStyle(.plain)
                .overlay {
                    if tasks.isEmpty {
                        if shelf == .running {
                            ContentUnavailableView(L10n.t("tasks.runningEmpty"), systemImage: "checkmark.circle")
                        } else {
                            ContentUnavailableView(L10n.t("tasks.parkedEmpty"), systemImage: "moon.zzz")
                        }
                    }
                }
                .refreshable { await appState.refresh() }
            }
        }
        .navigationTitle(TaskText.shelfTitle(shelf))
        .toolbarTitleDisplayMode(.inline)
        .taskDesk(desk, appState: appState)
    }
}

/// Everything that is done, the most recently finished first, by when: a page at a time as it is scrolled to. Until the
/// first page is here (or offline) it shows the last days', which come with the tasks.
private struct DoneTasksList: View {
    let appState: AppState
    let desk: TaskDesk
    let onOpen: (HomeRoute) -> Void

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
                        tasks: group.tasks, appState: appState, desk: desk, filed: appState.filedUnder, marked: false,
                        onOpen: onOpen)
                } header: {
                    gookoListHeader(TaskText.span(group.span))
                }
                .listSectionSeparator(.hidden)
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
        .listStyle(.plain)
        .listSectionSpacing(.compact)
        .overlay {
            if groups.isEmpty {
                if !more {
                    ContentUnavailableView(L10n.t("tasks.doneEmpty"), systemImage: "checkmark.circle")
                } else if appState.presentedStatus == .offline {
                    ContentUnavailableView(L10n.t("common.offline"), systemImage: "wifi.slash")
                } else if failed {
                    ContentUnavailableView {
                        Label(L10n.t("tasks.done.failed"), systemImage: "exclamationmark.circle")
                    } actions: {
                        Button(L10n.t("common.retry")) { Task { await load(fromStart: true) } }
                    }
                } else {
                    ProgressView()
                }
            }
        }
        // From the start on every connection, and on the way back from a task: what was finished meanwhile.
        .task(id: isConnected) { if isConnected { await load(fromStart: true) } }
        .refreshable {
            await appState.refresh()
            await load(fromStart: true)
        }
        // The server says nothing of an older one that is only called something else.
        .onChange(of: appState.board.lastRename) { _, renamed in
            guard let renamed, let at = pages.firstIndex(where: { $0.id == renamed.id }) else { return }
            pages[at].title = renamed.title
        }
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
    /// Where a row in the inbox is filed: its project, else the assistant whose list it is on (unless the person's Gooko).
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

/// A task in a list, two lines: its title and time, then where it is filed, what there is to say of it and its mark.
struct TaskRow: View {
    let task: TaskInfo
    var line = ""
    /// Its project or assistant, where the list has several.
    var who: String?
    /// Whether it has its mark (`RowMarkView`). Without one, words in the second line say that it has stopped on the person.
    var marked = true
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        let large = dynamicTypeSize.isAccessibilitySize
        let second = secondLine
        let mark = marked ? task.mark : nil
        VStack(alignment: .leading, spacing: 3) {
            if large {
                title.lineLimit(2)
                time
            } else {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    title.lineLimit(1).layoutPriority(1)
                    Spacer(minLength: 4)
                    time
                }
            }
            if !second.characters.isEmpty || mark != nil {
                Text(second)
                    .font(GookoFont.secondary)
                    .foregroundStyle(.secondary)
                    .lineLimit(large ? 2 : 1)
                    .endingIn(mark)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
    }

    private var title: some View {
        Text(task.title)
            .font(task.isDone ? GookoFont.body : GookoFont.bodyMedium)
            .foregroundStyle(task.isDone ? .secondary : .primary)
    }

    /// When it last changed, or was finished.
    @ViewBuilder
    private var time: some View {
        let at = task.isDone ? task.doneAt ?? task.updatedAt : task.updatedAt
        if at > 0 {
            RelativeTimeText(millis: at)
                .font(GookoFont.metaDigits)
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .fixedSize(horizontal: true, vertical: false)
        }
    }

    private var secondLine: AttributedString {
        var parts = [who, line].compactMap { $0 }.filter { !$0.isEmpty }.map { AttributedString($0) }
        if !marked, task.attention == .blocked {
            let word = TaskText.word(task, listName: "")
            if line == word { parts.removeLast() }
            var stopped = AttributedString(word)
            stopped.foregroundColor = AlertTone.waiting.ink
            parts.insert(stopped, at: who?.isEmpty == false ? 1 : 0)
        }
        return parts.dropFirst().reduce(parts.first ?? AttributedString()) { $0 + AttributedString(" · ") + $1 }
    }
}
