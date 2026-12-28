import Foundation
import Testing

@testable import Gooko

struct HomeSearchTests {
    private let response = SearchResponse(
        query: "login", tookMs: 0, indexing: nil,
        conversations: [
            Self.conversation("pip", kind: "assistant"), Self.conversation("s1"), Self.conversation("s2"),
            Self.conversation("s3"), Self.conversation("s4"),
        ],
        entities: [Self.entity("ticket", "APP-7"), Self.entity("file", "login.ts"), Self.entity("pr", "12", seq: 0)],
        messages: [], totalMessages: nil)

    @Test("What a search finds is grouped by kind, the first three of each, and says where there is more")
    func groups() {
        let groups = HomeSearchKind.groups(response)
        #expect(groups.map(\.kind) == [.tasks, .assistants, .work, .files])
        #expect(groups.map(\.hits.count) == [3, 1, 2, 1])
        #expect(groups.map(\.hasMore) == [true, false, false, false])
    }

    @Test("Asked for one kind, all of it shows and nothing else")
    func oneKind() {
        let groups = HomeSearchKind.groups(response, only: .tasks)
        #expect(groups.map(\.kind) == [.tasks])
        #expect(groups.first?.hits.count == 4)
        #expect(groups.first?.hasMore == false)
        #expect(HomeSearchKind.groups(response, only: .links).isEmpty)
    }

    @Test("A find opens its conversation where it was said, or at the end when no message holds it")
    func routes() {
        #expect(
            HomeSearchHit.entity(Self.entity("file", "login.ts")).route
                == .conversation("s1", jumpSeq: 4, title: "Fix login"))
        #expect(
            HomeSearchHit.entity(Self.entity("pr", "12", seq: 0)).route == .conversation("s1", title: "Fix login"))
    }

    private static func conversation(_ id: String, kind: String = "session") -> SearchConversationHit {
        SearchConversationHit(
            id: id, kind: kind, title: id, project: nil, branch: nil, archived: false, updatedAt: 0, preview: nil,
            pr: nil)
    }

    private static func entity(_ kind: String, _ key: String, seq: Int = 4) -> SearchEntityHit {
        SearchEntityHit(
            kind: kind, key: key, title: key, subtitle: nil, url: nil, iconKind: nil, conversationId: "s1",
            conversationTitle: "Fix login", conversationKind: "session", project: nil, archived: false, seq: seq,
            entryId: "e", timestampMs: 0, count: 1, prTone: nil, prNumber: nil)
    }
}
