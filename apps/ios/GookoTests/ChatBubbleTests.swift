import Foundation
import Testing
import UIKit

@testable import Gooko

/// The Markdown of a message bubble: nothing typed is lost, one color, and folded after ten lines whatever they are.
@MainActor
@Suite("Text of a message bubble")
struct ChatBubbleTests {
    private struct Case: Decodable {
        let why: String
        let text: String
        let shown: String
    }

    private let palette = ChatPalette.resolve(UITraitCollection(userInterfaceStyle: .light))

    private func layout(_ text: String, expanded: Bool = false) -> ChatRowLayout {
        ChatRowLayoutEngine.layout(
            ChatRow(id: "u", kind: .user(text: text, files: [], answers: []), gapAbove: 0),
            context: ChatLayoutContext(width: 393, palette: palette, expanded: expanded ? ["user:u"] : []))
    }

    /// The cases the desktop app runs too (test/bubble-text.test.ts).
    @Test("Nothing a person typed is missing from their bubble, over the cases both apps run")
    func sharedCases() throws {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(
            "../../../test/fixtures/markdown-typed.json")
        for item in try JSONDecoder().decode([Case].self, from: Data(contentsOf: file)) {
            let shown = ChatSelectableText.all(in: layout(item.text)).map { text in
                text.text(in: NSRange(location: 0, length: text.length))
            }
            let words = shown.joined(separator: " ").split(whereSeparator: \.isWhitespace).joined(separator: " ")
            #expect(words == item.shown, "\(item.why)")
        }
    }

    @Test("A link in a bubble opens and has the text's own color and no mark")
    func links() throws {
        let written =
            "看 [设计稿](https://github.com/acme/app) 和 https://github.com/acme/app/pull/12，还有 [本机](./a.md) ![图](https://example.com/a.png)"
        let text = try #require(ChatSelectableText.all(in: layout(written)).first?.pieces.first).layout.attributed
        var links: [String] = []
        let whole = NSRange(location: 0, length: text.length)
        text.enumerateAttributes(in: whole) { attributes, _, _ in
            #expect(attributes[.gookoLinkIcon] == nil)
            let color = attributes[.ctForegroundColor] as CFTypeRef?
            #expect(color.map { CFEqual($0, palette.userBubbleText) } == true)
        }
        text.enumerateAttribute(.link, in: whole) { value, _, _ in
            if let url = value as? URL { links.append(url.absoluteString) }
        }
        #expect(
            links == [
                "https://github.com/acme/app", "https://github.com/acme/app/pull/12", "https://example.com/a.png",
            ])
    }

    nonisolated private static func lines(_ count: Int, _ line: (Int) -> String) -> String {
        (1...count).map(line).joined(separator: "\n")
    }

    nonisolated private static let inCode: String = "```\n" + lines(20) { "line \($0)" } + "\n```"
    nonisolated private static let inTable: String = "| a | b |\n| - | - |\n" + lines(20) { "| \($0) | x |" }
    nonisolated private static let betweenBlocks: String = lines(10) { "line \($0)" } + "\n\n```\nlast\n```"

    @Test(
        "A long message folds wherever its ten lines end: in code, in a table, between two paragraphs",
        arguments: [inCode, inTable, betweenBlocks])
    func folds(text: String) {
        let folded = layout(text)
        let open = layout(text, expanded: true)
        #expect(folded.isFolded)
        #expect(!open.isFolded)
        #expect(open.height > folded.height)
    }
}
