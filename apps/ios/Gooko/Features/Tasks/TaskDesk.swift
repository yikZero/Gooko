import SwiftUI

/// What a person does with a task, wherever it shows (the inbox tab, a project's page, its conversation's details):
/// the requests, and what they need to ask or say on the way. Finishing a task deletes nothing and asks nothing: its
/// conversation stays, and saying something in it opens the task again.
@MainActor
@Observable
final class TaskDesk {
    /// A task to set aside: the sheet that asks until when.
    var toPark: TaskInfo?
    /// The alert that asks for a new name is up, for `naming`.
    var renaming = false
    var naming = Naming(id: "", title: "")
    var errorText: String?

    struct Naming: Equatable {
        let id: String
        var title: String
    }

    func askName(_ id: String, now title: String) {
        naming = Naming(id: id, title: title)
        renaming = true
    }

    private struct Request: Hashable {
        let method: RpcMethod
        /// The task or suggestion it is about.
        let id: String?
    }

    /// Requests under way: a second tap while one is out does nothing.
    private var inFlight: Set<Request> = []

    /// Whether something asked of this task or suggestion is under way: its row is dimmed.
    func isWaiting(_ id: String) -> Bool { inFlight.contains { $0.id == id } }

    /// The list itself comes back from the server (`tasks`): the request is under way until it says something new. Only a
    /// refusal is said here, or by `refused` where a sheet that is up asked. `then`: with the answer. False: the same is
    /// under way already, and neither is called.
    @discardableResult
    func request(
        _ appState: AppState, _ method: RpcMethod, _ params: [String: JSONValue], then: ((JSONValue?) -> Void)? = nil,
        refused: ((_ reason: String?) -> Void)? = nil
    ) -> Bool {
        let what = Request(method: method, id: params["id"]?.stringValue)
        guard inFlight.insert(what).inserted else { return false }
        let row = what.id.map { appState.board.row($0) }
        Task {
            defer { inFlight.remove(what) }
            do {
                // On its own line: inside `then?(…)` it would not be sent at all when there is no `then`.
                let answer = try await appState.request(method: method, params: params, timeout: .seconds(45))
                then?(answer)
                // Not after a new name: it may be changed again at once, and moves no row.
                if let id = what.id, let row, method != .sessionsRename { await appState.board.moved(id, from: row) }
            } catch {
                if let refused { refused(error.textUnlessCancelled) } else { errorText = error.textUnlessCancelled }
            }
        }
        return true
    }

    func act(_ appState: AppState, _ method: RpcMethod, _ id: String, _ extra: [String: JSONValue] = [:]) {
        request(appState, method, extra.merging(["id": .string(id)]) { _, id in id })
    }

    /// Done: off the open list. In the middle of a turn or of its setup it is stopped by the person first: said, rather
    /// than sent and refused. `then`: once the server has it finished, for the person who asked; not when it was refused.
    /// One whose chat says that its answer is given (`isAnswered`) is over for them: the server sees to the rest.
    func done(_ appState: AppState, _ id: String, isAnswered: Bool = false, then: (() -> Void)? = nil) {
        guard isAnswered || appState.conversations.first(where: { $0.id == id })?.isBusy != true else {
            errorText = L10n.t("tasks.stopFirst")
            return
        }
        request(appState, .tasksComplete, ["id": .string(id)]) { _ in then?() }
    }

    /// Set aside until `until` with the person's one line on why, for the sheet that asked: as `request` does.
    func park(
        _ appState: AppState, _ task: TaskInfo, until: Date, note: String, then: @escaping () -> Void,
        refused: @escaping (_ reason: String?) -> Void
    ) -> Bool {
        var params: [String: JSONValue] = ["id": .string(task.id), "until": .number(TaskParkTimes.millis(until))]
        let trimmed = note.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty { params["note"] = .string(trimmed) }
        return request(appState, .tasksPark, params, then: { _ in then() }, refused: refused)
    }

    func rename(_ appState: AppState) {
        let naming = naming
        let title = naming.title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty else { return }
        request(appState, .sessionsRename, ["id": .string(naming.id), "title": .string(title)]) { _ in
            appState.renamed(conversation: naming.id, to: title)
        }
    }

    /// Starts what waits to be started: on to the conversation it became.
    func start(_ appState: AppState, _ suggestion: SuggestionInfo, onOpen: @escaping (HomeRoute) -> Void) {
        request(appState, .suggestionsAccept, ["id": .string(suggestion.id)]) { answer in
            if let id = answer?["conversationId"]?.stringValue { onOpen(.conversation(id, title: suggestion.title)) }
        }
    }
}

extension View {
    /// The alerts and the sheets a task needs; put once on the screen that shows it.
    func taskDesk(_ desk: TaskDesk, appState: AppState) -> some View {
        modifier(TaskDeskModifier(desk: desk, appState: appState))
    }
}

extension View {
    /// The row of a task or suggestion: dimmed while what was asked of it is under way.
    func dimmed(whileWaiting id: String, on desk: TaskDesk) -> some View {
        let isWaiting = desk.isWaiting(id)
        return opacity(isWaiting ? 0.4 : 1).animation(.easeOut(duration: 0.2), value: isWaiting)
    }
}

private struct TaskDeskModifier: ViewModifier {
    @Bindable var desk: TaskDesk
    let appState: AppState

    func body(content: Content) -> some View {
        content
            .alert(L10n.t("tasks.requestFailed"), item: $desk.errorText) { _ in
                Button(L10n.t("common.close"), role: .cancel) {}
            } message: { errorText in
                Text(errorText)
            }
            .alert(L10n.t("tasks.renameTitle"), isPresented: $desk.renaming) {
                TextField(L10n.t("tasks.renameTitle"), text: $desk.naming.title)
                Button(L10n.t("common.cancel"), role: .cancel) {}
                Button(L10n.t("common.save")) { desk.rename(appState) }
                    .disabled(desk.naming.title.allSatisfy(\.isWhitespace))
            }
            .sheet(item: $desk.toPark) { task in
                TaskParkSheet(task: task, appState: appState, desk: desk)
            }
    }
}

/// The rows of some tasks, inside a `Section`: each opens its conversation, is finished by a swipe right and set aside by
/// a swipe left, and has the rest in its menu.
struct TaskRows: View {
    let tasks: [TaskInfo]
    let appState: AppState
    let desk: TaskDesk
    /// Where a row is filed (a project, an assistant), which it says when there is nothing else to say of it.
    var filed: (TaskInfo) -> String? = { _ in nil }
    /// What the heading over them says already, and no row again.
    var heading: TaskWord?

    var body: some View {
        let isConnected = appState.connectionStatus == .connected
        let prTones = appState.conversations.reduce(into: [String: PrTone]()) { $0[$1.id] = $1.pr?.shownTone }
        ForEach(tasks) { task in
            NavigationLink(value: HomeRoute.conversation(task.id, title: task.title)) {
                // How long it has waited moves on by itself.
                if task.row?.since != nil {
                    TimelineView(.everyMinute) { context in
                        row(task, pr: prTones[task.id], now: max(context.date, Date()))
                    }
                } else {
                    row(task, pr: prTones[task.id])
                }
            }
            .dimmed(whileWaiting: task.id, on: desk)
            // What its mark says, or where it stands, is said: a mark is only drawn.
            .accessibilityValue(spoken(task))
            .gookoLinedRow()
            // Right: done (finishing deletes nothing, so a swipe all the way is enough), or back from done.
            .swipeActions(edge: .leading, allowsFullSwipe: true) {
                if isConnected { finishButton(task, felt: true).tint(.gray) }
            }
            // Left: later (until a time), or, when it is set aside already, now.
            .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                if isConnected { parkButton(task, felt: true).tint(.gray) }
            }
            .contextMenu {
                if isConnected {
                    finishButton(task)
                    parkButton(task)
                    Button {
                        desk.askName(task.id, now: task.title)
                    } label: {
                        Label(L10n.t("tasks.rename"), icon: .pencil)
                    }
                }
            }
        }
    }

    private func row(_ task: TaskInfo, pr: PrTone?, now: Date = Date()) -> some View {
        let line = TaskText.line(task, listName: appState.taskListName(task.list), heading: heading, now: now)
        return TaskRow(
            task: task, line: line.says.isEmpty ? filed(task) ?? "" : line.says, when: line.when, pr: pr)
    }

    private func spoken(_ task: TaskInfo) -> String {
        let listName = appState.taskListName(task.list)
        return TaskText.markWord(task, listName: listName) ?? TaskText.word(task, listName: listName)
    }

    /// `felt`: a swipe answers with a tap of its own.
    private func finishButton(_ task: TaskInfo, felt: Bool = false) -> some View {
        Button {
            if felt { UIImpactFeedbackGenerator(style: .light).impactOccurred() }
            if task.isDone { desk.act(appState, .tasksReopen, task.id) } else { desk.done(appState, task.id) }
        } label: {
            task.isDone
                ? Label(L10n.t("tasks.reopen"), icon: .arrowUndoUp)
                : Label(L10n.t("tasks.markDone"), icon: .checkmark1)
        }
    }

    private func parkButton(_ task: TaskInfo, felt: Bool = false) -> some View {
        TaskParkButton(task: task, appState: appState, desk: desk, felt: felt)
    }
}

/// Sets a task aside, or puts it back. Not on what is done, nor on what is stopped on the person: the server refuses to
/// set that aside (it would come straight back).
struct TaskParkButton: View {
    let task: TaskInfo
    let appState: AppState
    let desk: TaskDesk
    /// A swipe answers with a tap of its own.
    var felt = false

    var body: some View {
        if task.attention == .parked {
            Button {
                if felt { UIImpactFeedbackGenerator(style: .light).impactOccurred() }
                desk.act(appState, .tasksUnpark, task.id)
            } label: {
                Label(L10n.t("tasks.unpark"), icon: .eyeOpen)
            }
        } else if !task.isDone && task.attention != .blocked {
            Button {
                desk.toPark = task
            } label: {
                Label(L10n.t("tasks.park"), icon: .clock)
            }
        }
    }
}

extension TaskInfo {
    /// Whether the check in its chat's bar finishes it now: it has stopped, and is not finished. What still works for it
    /// after its turn (a command, a message that waits, a result on its way back) would be stopped with it, so not then:
    /// its mark says so also when the task stands in the inbox for something else.
    var canBeCheckedOff: Bool { attention != .running && mark != .running && !isDone }
}

extension AppState {
    /// Whether the check in the bar of this chat can be tapped: `isWorking` is what the chat itself shows, which is ahead
    /// of the lists for a moment.
    func canCheckOff(_ id: String, isWorking: Bool, isAnswered: Bool = false) -> Bool {
        guard !isWorking, let conversation = conversations.first(where: { $0.id == id }),
            conversation.kind == "session", conversation.doneAt == nil, isAnswered || !conversation.isBusy
        else { return false }
        guard let task = tasks.first(where: { $0.id == id }) else { return false }
        // The list still has that turn; a command it left running is another activity.
        return task.canBeCheckedOff || (isAnswered && task.attention == .running && task.activity == "running")
    }

    /// A finished task that is not in the lists any more has its name from the snapshot or from `tasks.history.list`, which do
    /// not come again for a new one.
    func renamed(conversation id: String, to title: String) {
        board.lastRename = TaskBoard.Rename(id: id, title: title)
        guard let vm = viewModels[id], var info = vm.info else { return }
        info.title = title
        vm.setInfo(info)
    }

    /// The person's own Gooko: the list a task is on unless an assistant's.
    var homeConversationId: String? { conversations.first { $0.kind == "main" }?.id }

    /// An assistant's name, the person's own Gooko's, or that the assistant is gone (its tasks are still theirs to see).
    func taskListName(_ id: String) -> String {
        if let name = assistants.first(where: { $0.conversationId == id })?.name { return name }
        let own = conversations.first { $0.kind == "main" }
        return own == nil || id == own?.id ? own?.title ?? "Gooko" : L10n.t("tasks.goneAssistant")
    }
}
