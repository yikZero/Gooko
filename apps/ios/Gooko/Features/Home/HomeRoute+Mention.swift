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

    /// Home's stack at a cold launch: straight into the assistant last talked with (Home one swipe back), unless a
    /// notification or a link is about to open another conversation, or there is none yet (no cached list).
    static func launch(assistantId: String?, pendingDeepLink: String?) -> [HomeRoute] {
        guard pendingDeepLink == nil, let assistantId else { return [] }
        return [.conversation(assistantId)]
    }

    /// A tab's stack once its chat is left for another tab (a link to the inbox): the conversations on top go, so coming back
    /// to the tab shows its list.
    static func leavingConversations(_ path: [HomeRoute]) -> [HomeRoute] {
        var path = path
        while case .conversation = path.last { path.removeLast() }
        return path
    }

    /// A tab's stack once the person finished a task from its chat: back to where they opened it, the list or another
    /// chat. As it is when that chat is not the page on top any more: they have gone on, and are not taken from there.
    static func leavingFinished(_ path: [HomeRoute], task: String) -> [HomeRoute] {
        guard case .conversation(task, _, _) = path.last else { return path }
        return path.dropLast()
    }

    /// Home's stack for a conversation opened from outside (a notification, a link, a task just started): a session
    /// under its project's page, so Back lands where it lives; an assistant straight off Home.
    static func home(
        for id: String, project: String?, isSession: Bool, projects: [String]
    ) -> [HomeRoute] {
        guard isSession else { return [.conversation(id)] }
        return [.project(HomeProjectItem.routeId(project: project, projects: projects)), .conversation(id)]
    }
}
