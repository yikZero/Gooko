import Foundation

/// Which assistants the person talks with, the last one opened first: the app opens on the last.
enum RecentAssistants {
    static let defaultsKey = "gooko.recentAssistants"

    static func opening(_ id: String, _ recent: [String]) -> [String] {
        [id] + recent.filter { $0 != id }
    }

    /// What a cold launch opens: the last one opened, the person's Gooko when there is none (or it is gone).
    static func launch(recent: [String], assistants: [ConversationInfo]) -> String? {
        recent.first { id in assistants.contains { $0.id == id } } ?? assistants.first { $0.kind == "main" }?.id
    }
}

extension AppState {
    var launchConversationId: String? {
        RecentAssistants.launch(recent: recentAssistantIds, assistants: conversations.homeAssistants)
    }

    func forgetRecentAssistants() {
        recentAssistantIds = []
        UserDefaults.standard.removeObject(forKey: RecentAssistants.defaultsKey)
    }

    /// A chat came on screen.
    func noteOpened(_ id: String) {
        guard recentAssistantIds.first != id, conversations.homeAssistants.contains(where: { $0.id == id }) else {
            return
        }
        recentAssistantIds = RecentAssistants.opening(id, recentAssistantIds)
        UserDefaults.standard.set(recentAssistantIds, forKey: RecentAssistants.defaultsKey)
    }
}
