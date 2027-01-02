extension HomeRoute {
    /// Where a tapped mention chip leads from `path`: back to the target's conversation when it is already in the
    /// stack (mentions back and forth do not grow it), nowhere when it is the one on screen, else one step deeper.
    static func afterMention(_ path: [HomeRoute], target: String) -> [HomeRoute] {
        let index = path.lastIndex {
            if case .conversation(let id, _, _) = $0 { return id == target }
            return false
        }
        if let index { return Array(path[...index]) }
        return path + [.conversation(target)]
    }

    /// The assistants' stack at a cold launch: straight into the one last talked with (the list one swipe back), unless a
    /// notification or a link is about to open another conversation, or there is none yet (no cached list).
    static func launch(assistantId: String?, destination: Destination?) -> [HomeRoute] {
        guard destination == nil || destination == .newTask, let assistantId else { return [] }
        return [.conversation(assistantId)]
    }

    /// A tab's stack once the person finished a task from its chat: back to where they opened it, the list or another
    /// chat. As it is when that chat is not the page on top any more: they have gone on, and are not taken from there.
    static func leavingFinished(_ path: [HomeRoute], task: String) -> [HomeRoute] {
        guard case .conversation(task, _, _) = path.last else { return path }
        return path.dropLast()
    }
}

extension [ConversationInfo] {
    /// How many besides `id` have something unread in the list of a place: the assistants, or the open tasks.
    func unread(beside id: String, in place: AppTab) -> Int {
        count {
            $0.unread && $0.id != id && $0.doneAt == nil && $0.setup != "archived"
                && AppTab.place(of: $0.id) == place
        }
    }
}

extension AppTab {
    /// The place a conversation is in, by its id alone: the lists may not be there yet, and an old task is in none.
    static func place(of id: String) -> AppTab { ConversationIds.isLongTerm(id) ? .assistants : .tasks }

    /// What asks for the person behind each icon of the bar: an assistant or a task that goes on only once they act, else
    /// an assistant's new reply (many tasks have one, so that says nothing). Not over the list on screen, whose rows say it,
    /// nor for the conversation that is open.
    static func asks(
        open: AppTab, path: [HomeRoute], assistants: [ConversationInfo], tasks: [TaskInfo]
    ) -> [AppTab: AlertTone] {
        var asks: [AppTab: AlertTone] = [:]
        var shown: String?
        if case .conversation(let id, _, _) = path.last { shown = id }
        if open != .assistants || !path.isEmpty {
            asks[.assistants] = RowMark.of(assistants.filter { $0.id != shown }.map(\.shownMark))?.alert
        }
        if open != .tasks || !path.isEmpty, tasks.contains(where: { $0.attention == .blocked && $0.id != shown }) {
            asks[.tasks] = .waiting
        }
        return asks
    }
}
