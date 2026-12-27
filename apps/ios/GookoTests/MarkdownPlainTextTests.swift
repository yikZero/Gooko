import Foundation
import Testing

@testable import Gooko

/// A Markdown text as its words, over the cases the server and the desktop app run too:
/// test/fixtures/markdown-text.json (test/markdown-text.test.ts).
@Suite("Markdown plain text")
struct MarkdownPlainTextTests {
    private struct Case: Decodable {
        let why: String
        let markdown: String
        let text: String
    }

    @Test("The words of a Markdown text, over the cases both apps run")
    func sharedCases() throws {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(
            "../../../test/fixtures/markdown-text.json")
        for item in try JSONDecoder().decode([Case].self, from: Data(contentsOf: file)) {
            #expect(MarkdownPlainText.lines(item.markdown) == item.text, "\(item.why)")
        }
    }
}
