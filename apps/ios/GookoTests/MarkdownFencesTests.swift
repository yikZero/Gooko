import Foundation
import Testing

@testable import Gooko

/// Which lines are fenced code, over the cases the server and the desktop app run too: test/fixtures/markdown-fences.json
/// (test/markdown-fences.test.ts).
@Suite("Markdown fences")
struct MarkdownFencesTests {
    private struct Case: Decodable {
        let why: String
        let lines: [String]
        let code: [Bool]
    }

    @Test("Which lines are fenced code, over the cases both apps run")
    func sharedCases() throws {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(
            "../../../test/fixtures/markdown-fences.json")
        for item in try JSONDecoder().decode([Case].self, from: Data(contentsOf: file)) {
            var fences = MarkdownFences()
            #expect(item.lines.map { fences.isCode($0) } == item.code, "\(item.why)")
        }
    }
}
