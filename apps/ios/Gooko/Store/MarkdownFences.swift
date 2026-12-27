import Foundation

/// Which lines of a Markdown text are fenced code, for whatever changes or reads a text line by line and must leave code
/// as written. The same rule as `src/shared/markdown-fences.ts`; both run test/fixtures/markdown-fences.json. A fence
/// closes only on a line of nothing but its own character, at least as long as the one that opened it, so a block of four
/// backticks holds one of three. Any indentation counts, and a list mark before an opening one, as in a list item.
///
/// Two places are stricter about which lines open a fence, and keep their own reading: where a text may be cut into
/// blocks that are laid out apart (`splitTopLevelChunks`), and how the unfinished end of a streamed one goes on
/// (`ChatStreamingTail`).
struct MarkdownFences {
    private var open: String?

    /// Takes the lines in order: whether this one is part of a block, its fence lines included.
    mutating func isCode(_ line: some StringProtocol) -> Bool {
        let inside = open != nil
        open = Self.next(open, line)
        return inside || open != nil
    }

    /// The fence open after `line` (its marker), or nil outside code.
    static func next(_ open: String?, _ line: some StringProtocol) -> String? {
        if let open, let mark = open.first {
            let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
            return trimmed.allSatisfy({ $0 == mark }) && trimmed.count >= open.count ? nil : open
        }
        let body = afterListMarks(line.drop(while: \.isWhitespace))
        guard let mark = body.first, mark == "`" || mark == "~" else { return nil }
        let marker = body.prefix(while: { $0 == mark })
        guard marker.count >= 3 else { return nil }
        // A backtick after the marker makes it inline code.
        if mark == "`" && body.dropFirst(marker.count).contains("`") { return nil }
        return String(marker)
    }

    /// `- 1. text` → `text`: a list item can begin with a fence on its own line.
    private static func afterListMarks<Line: StringProtocol>(_ line: Line) -> Line.SubSequence {
        var body = line[...]
        while let first = body.first {
            var rest = body.dropFirst()
            if first.isASCII, first.isNumber {
                let digits = body.prefix(while: { $0.isASCII && $0.isNumber })
                rest = body[digits.endIndex...]
                guard digits.count <= 9, let end = rest.popFirst(), end == "." || end == ")" else { break }
            } else if !"-*+".contains(first) {
                break
            }
            let text = rest.drop(while: { $0 == " " || $0 == "\t" })
            guard text.startIndex > rest.startIndex else { break }
            body = text
        }
        return body
    }
}
