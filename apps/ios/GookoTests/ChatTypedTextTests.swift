import Foundation
import Testing
import UIKit

@testable import Gooko

/// The text of a message bubble: what was typed, with only code and links told apart, in one color.
@MainActor
@Suite("Text of a message bubble")
struct ChatTypedTextTests {
    private struct Case: Decodable {
        let why: String
        let text: String
        let parts: [[String]]
    }

    private let palette = ChatPalette.resolve(UITraitCollection(userInterfaceStyle: .light))

    private func bubble(_ text: String) throws -> (layout: ChatTextLayout, copied: String) {
        let row = ChatRowLayoutEngine.layout(
            ChatRow(id: "u", kind: .user(text: text, files: [], answers: []), gapAbove: 0),
            context: ChatLayoutContext(width: 393, palette: palette, expanded: []))
        let shown = try #require(ChatSelectableText.all(in: row).first)
        return (
            try #require(shown.pieces.first).layout, shown.text(in: NSRange(location: 0, length: shown.length))
        )
    }

    /// The desktop runs the same cases (test/typed-text.test.ts).
    @Test("Only code and links are told apart in what was typed, over the cases both apps run")
    func sharedCases() throws {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(
            "../../../test/fixtures/typed-text.json")
        for item in try JSONDecoder().decode([Case].self, from: Data(contentsOf: file)) {
            let parts = ChatTypedText.parts(item.text).map { part in
                switch part {
                case .text(let text): ["text", text]
                case .code(let code): ["code", code]
                case .block(let code): ["block", code]
                case .link(let words, let url): ["link", words, url.absoluteString]
                }
            }
            #expect(parts == item.parts, "\(item.why)")
        }
    }

    @Test("A bubble keeps numbers, indents and marks, and is copied as it reads")
    func asTyped() throws {
        let typed = "1. 好\n3. 不行\n\nif x:\n    return \\d+\\.\\d+ **a**"
        #expect(try bubble(typed).copied == typed)
        #expect(try bubble("跑 `ls -a`：\n```sh\ncd a\n\n  ls\n```\n好").copied == "跑 ls -a：\ncd a\n\n  ls\n好")
    }

    @Test("Everything in a bubble has the text's own color, a link opens, and none has a mark")
    func oneColor() throws {
        let layout = try bubble("看 [设计稿](https://github.com/acme/app)、https://github.com/acme/app/pull/12、`code`")
            .layout
        let whole = NSRange(location: 0, length: layout.attributed.length)
        layout.attributed.enumerateAttributes(in: whole) { attributes, _, _ in
            let color = attributes[.ctForegroundColor] as CFTypeRef?
            #expect(color.map { CFEqual($0, palette.userBubbleText) } == true)
        }
        #expect(layout.linkIconRects.isEmpty)
        #expect(layout.pillRects.count == 1)
        #expect(
            Set(layout.linkEntries.map(\.url.absoluteString)) == [
                "https://github.com/acme/app", "https://github.com/acme/app/pull/12",
            ])
    }

    @Test(
        "A block of code has its room inside the text, wherever it stands",
        arguments: ["```\nlet a = 1\n\n  b\n```", "前\n```\nlet a = 1\n```\n后", "```\na\n```\n```\nb\n```\n后"])
    func blocks(text: String) throws {
        let layout = try bubble(text).layout
        let blocks = layout.codeBlockRects
        #expect(blocks.count == text.components(separatedBy: "```").count / 2)
        for (index, block) in blocks.enumerated() {
            #expect(block.minY >= 0 && block.maxY <= layout.size.height)
            if index > 0 { #expect(block.minY > blocks[index - 1].maxY) }
        }
        layout.withLines { lines, origins in
            for (line, origin) in zip(lines, origins) {
                let at = CTLineGetStringRange(line).location
                let inBlock = layout.attributed.attribute(.gookoCodeBlock, at: at, effectiveRange: nil) != nil
                // Its baseline is in a block exactly when its text is.
                #expect(blocks.contains { $0.contains(CGPoint(x: 1, y: origin.y)) } == inBlock)
            }
        }
    }
}
