import Foundation
import Testing

@testable import Gooko

/// What the search without a connection finds and marks, over the cases the server's index and the desktop app run too:
/// test/fixtures/search-match.json (test/search-match.test.ts).
@Suite("Search match")
struct SearchMatchTests {
    private struct Case: Decodable {
        let why: String
        let query: String
        let text: String
        /// What is marked in the text that is found; none for one that is not.
        let marks: [String]?
    }

    @Test("The search without a connection finds and marks what the shared cases say")
    func sharedCases() async throws {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(
            "../../../test/fixtures/search-match.json")
        let cases = try JSONDecoder().decode([Case].self, from: Data(contentsOf: file))
        #expect(!cases.isEmpty)
        let store = HistoryCacheStore(databaseURL: nil)
        for (index, item) in cases.enumerated() {
            let entry = ProjectedEntry.user(ProjectedUserEntry(seq: 1, id: "e1", text: item.text))
            await store.save(conversation: "c\(index)", epoch: 1, entries: [entry])
        }
        for (index, item) in cases.enumerated() {
            let found = await store.searchLocal(query: item.query, conversationId: "c\(index)").messages.first
            let marks = found.map { hit in
                hit.highlights.map {
                    (hit.snippet as NSString).substring(with: NSRange(location: $0[0], length: $0[1] - $0[0]))
                }
            }
            #expect(marks == item.marks, "\(item.why)")
        }
    }
}
