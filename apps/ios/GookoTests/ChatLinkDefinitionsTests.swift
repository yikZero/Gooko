import Foundation
import TearPBT
import TearPBTSwiftTesting
import Testing
import UIKit

@testable import Gooko

/// A long answer is laid out in blocks that are kept (`StreamingProseBlockCache`), unless it defines a link, which holds
/// for all of its blocks. Kept or not, it must say the same, with the same links.
@Suite("Links defined in an answer")
struct ChatLinkDefinitionsTests {
    /// What is drawn of an answer, line by line, a link as `words→address`.
    private static func drawn(_ markdown: String, writes: Bool) -> [String] {
        let row: ChatRow = writes ? .turn([], live: .saying(markdown)) : .turn([.text(id: "a", markdown: markdown)])
        let lines = row.drawn().nodes.flatMap { node -> [String] in
            switch node {
            case .text(_, let text): words(text.attributed)
            case .code(_, let code): ["```\(code.language)"] + code.code.components(separatedBy: "\n")
            default: []
            }
        }
        // While it is written, the first says what the turn is at.
        return Array(lines.dropFirst(writes ? 1 : 0))
    }

    /// The same of an answer that is read in one, whatever it is made of: no block of it is kept.
    private static func whole(_ markdown: String, writes: Bool) -> [String] {
        let palette = ChatPalette.resolve(UITraitCollection(userInterfaceStyle: .light))
        var style = ChatMarkdown.Style(
            textColor: palette.label, secondaryColor: palette.muted, linkColor: palette.link, palette: palette)
        style.streaming = writes
        return ChatMarkdown.blocks(markdown, style: style).flatMap { block -> [String] in
            switch block {
            case .text(let text): words(text)
            case .code(let language, let code): ["```\(language ?? "code")"] + code.components(separatedBy: "\n")
            default: []
            }
        }
    }

    private static func words(_ text: NSAttributedString) -> [String] {
        var out = ""
        text.enumerateAttribute(.link, in: NSRange(location: 0, length: text.length)) { link, range, _ in
            let words = text.attributedSubstring(from: range).string
            out += link.map { "\(words)→\($0)" } ?? words
        }
        // As it is laid out, an address may break anywhere.
        return out.replacingOccurrences(of: "\u{200B}", with: "").components(separatedBy: "\n")
    }

    private static func isKept(_ markdown: String) -> Bool {
        StreamingProseBlockCache.splitTopLevelChunks(markdown) != nil
    }

    @Test(
        "Code and sentences with \"]:\" leave the blocks of an answer kept",
        arguments: [
            "```py\nfor i in arr[0]:\n    pass\n```",
            "```ts\ninterface Sizes {\n  [key: string]: number;\n}\n\n[id]: value\n```",
            "- Run it:\n\n  ```ts\n  [key: string]: number\n  ```",
            "1. Run it:\n   ```ts\n   [key: string]: number\n   ```",
            "10. Run it:\n    ```ts\n    [key: string]: number\n    ```",
            "- One\n- ```ts\n  [key: string]: number\n  ```",
            "~~~~\n```\n[key]: value\n~~~~",
            "The type is `dict[str, int]:` and arr[0]: is its first",
            "[Note]: this is a sentence, no address",
        ])
    func definesNothing(block: String) {
        let text = "See [key] and [id].\n\n\(block)\n\nThe end."
        #expect(Self.isKept(text))
        for writes in [true, false] {
            #expect(Self.drawn(text, writes: writes) == Self.whole(text, writes: writes))
        }
    }

    @Test(
        "A link defined anywhere in an answer is one in the blocks before it, as the system reads Markdown",
        arguments: [
            "[id]: https://example.com", "  [id]: <https://example.com> \"Title\"", "[id]:\nhttps://example.com",
            "> [id]: https://example.com", "- Sources\n- [id]: https://example.com",
            "```py\narr[0]:\n```\n\n[id]: https://example.com",
            // The list ends and the code in it with it, though nothing closed that.
            "- Run it:\n  ```\n  ls\n\nThen:\n\n[id]: https://example.com",
            "- ```sh\n  ls\n  ```\n\n  [id]: https://example.com",
            "<div>\n```\n</div>\n\n[id]: https://example.com",
            // What looks like a fence and is none.
            "[a\n    ~~~\nb]: https://example.com/other\n[id]: https://example.com",
            "#Note\n2. ```\n\n   [id]: https://example.com",
            "100. One\n    ```\n\n     [id]: https://example.com",
            "\u{3000}```\n\n  [id]: https://example.com",
            "# Title\r\n[id]: https://example.com",
        ])
    func definesALink(block: String) {
        let text = "See [id].\n\nMore.\n\n\(block)"
        for writes in [true, false] {
            #expect(Self.drawn(text, writes: writes).first == "See id→https://example.com.")
        }
    }

    @Test(
        "Letter by letter, an answer says what it would if none of it was kept: a link is there once its definition is whole"
    )
    func whileItIsWritten() {
        let text = """
            See [the guide] and arr[0]: first.

            ```py
            def f(arr: list[int]):
            [key]: 1

            ```

            Then more.

            [the
            guide]: https://example.com/guide "The guide"

            The end.
            """
        var linkedAfter: String?
        for end in text.indices.dropFirst() {
            let written = String(text[..<end])
            let drawn = Self.drawn(written, writes: true)
            #expect(
                drawn == Self.whole(written, writes: true),
                "after \(written.suffix(20).debugDescription)")
            if drawn.first?.contains("→") == true { linkedAfter = linkedAfter ?? written }
        }
        #expect(linkedAfter?.split(separator: "\n").last?.hasPrefix("guide]: https:") == true)
    }

    @Test(
        "Whatever an answer is made of, and wherever it has got to, it says what it would if none of it was kept",
        .tearProperty(profile: .pr))
    func anyAnswer() throws {
        let blocks = [
            "See [id] and [key].", "[id]: https://example.com", "[id]:", "https://example.com", "[key]: a b c",
            "```ts\n[key]: value\n```", "```\n[id]: a", "```", "~~~\n```\n~~~", "- one\n- [id]: https://example.com",
            "- Run it:\n  ```sh\n  [key]: value\n  ```", "  ```\n  ls\n  ```", "> [key]: https://example.com",
            "arr[0]: first", "# Title", "1. one\n2. two",
        ]
        let gen = Gen.tuple(
            Gen.array(Gen.int(in: 0...(blocks.count - 1)), minLength: 1, maxLength: 7), Gen.int(in: 0...30))
        try checkProperty(gen, config: PropertyConfig(failureDir: "none")) { cx, input in
            let text = String((["See [id]."] + input.0.map { blocks[$0] }).joined(separator: "\n\n").dropLast(input.1))
            for writes in [true, false] {
                let drawn = Self.drawn(text, writes: writes)
                let whole = Self.whole(text, writes: writes)
                try cx.assert(drawn == whole, "\(text.debugDescription): \(drawn) is not \(whole)")
            }
        }
    }
}
