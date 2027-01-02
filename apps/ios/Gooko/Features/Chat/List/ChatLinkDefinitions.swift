import Foundation

/// Whether a Markdown text may define a link (`[id]: https://example.com` on a line of its own). One holds for the whole
/// text, also for what stands before it, so a block laid out apart from the others would not know of it
/// (`splitTopLevelChunks`). `arr[0]:` in a sentence and `[key: string]: number` in a code block define nothing.
///
/// It reads lines and does not parse. Where lines alone do not say whether something is code, it counts as text: a
/// definition that is none costs the cache, one that was missed shows a link as plain words.
enum ChatLinkDefinitions {
    static func mayBe(in markdown: String) -> Bool {
        guard markdown.contains("]:") else { return false }
        /// The fence that is open, and how far in it begins.
        var fence: (marker: String, column: Int)?
        var knowsCode = true
        /// A label began on a line before: it may go on over several.
        var inLabel = false
        /// Right below text: how far in its words begin, in the line where that is furthest.
        var textColumn: Int?
        let lines = markdown.split(omittingEmptySubsequences: false) { $0 == "\n" || $0 == "\r\n" || $0 == "\r" }
        for line in lines {
            let body = line.drop(while: isBlank)
            guard !body.isEmpty else {
                (inLabel, textColumn) = (false, nil)
                continue
            }
            let indent = column(of: body.startIndex, in: line)
            if knowsCode {
                let next = MarkdownFences.next(fence?.marker, line)
                if let open = fence {
                    // Further left, the list that the code is in may have ended, and the code with it. A closing fence
                    // further right, or with another kind of space, may be a line of the code.
                    let closes =
                        indent <= max(open.column, 3) && body.allSatisfy { isBlank($0) || $0 == open.marker.first }
                    if indent >= open.column, next != nil || closes {
                        if next == nil { fence = nil }
                        continue
                    }
                    knowsCode = false
                } else if let next, let start = line.firstRange(of: next)?.lowerBound {
                    // In the middle of a label it may be a word of that, and right below text one of the text.
                    let isOwnLine = start == body.startIndex || beginsListBelowText(body)
                    let isSure =
                        !inLabel && start == MarkdownFences.afterListMarks(body).startIndex
                        && textColumn.map { isOwnLine && (indent <= 3 || indent >= $0) } ?? true
                    if isSure {
                        fence = (next, column(of: start, in: line))
                        textColumn = nil
                        continue
                    }
                    knowsCode = false
                }
            }
            let text = withoutMarks(body)
            textColumn = max(textColumn ?? 0, column(of: text.startIndex, in: line))
            // In HTML a fence opens nothing, and where that ends depends on the tag.
            if text.first == "<" { knowsCode = false }
            guard inLabel || text.first == "[" else { continue }
            switch label(text.first == "[" ? text.dropFirst() : text) {
            case .open: inLabel = true
            case .none: inLabel = false
            case .closed(let rest):
                if rest.first == ":", mayBeTarget(rest.dropFirst()) { return true }
                inLabel = false
            }
        }
        return false
    }

    private enum Label {
        case open, none
        /// With what follows the bracket.
        case closed(Substring)
    }

    private static func label(_ text: Substring) -> Label {
        var index = text.startIndex
        while index < text.endIndex {
            switch text[index] {
            case "\\": index = text.index(after: index)
            case "[": return .none
            case "]": return .closed(text[text.index(after: index)...])
            default: break
            }
            if index < text.endIndex { index = text.index(after: index) }
        }
        return .open
    }

    /// An address, and after it nothing or a title. None yet: it may stand on the next line, or is still being written.
    private static func mayBeTarget(_ text: Substring) -> Bool {
        let target = text.drop(while: isBlank)
        guard let first = target.first, first != "<" else { return true }
        let title = target.drop { !isBlank($0) }.drop(while: isBlank)
        return title.first.map { "\"'(".contains($0) } ?? true
    }

    /// Only these do without a blank line before them. A number other than 1 goes on with the sentence.
    private static func beginsListBelowText(_ body: Substring) -> Bool {
        ["-", "*", "+", "1.", "1)"].contains { body.hasPrefix($0) }
    }

    /// Without the marks of the quotes and lists it stands in: a definition in one holds for all of the text too.
    private static func withoutMarks(_ body: Substring) -> Substring {
        var text = body
        while true {
            var rest = MarkdownFences.afterListMarks(text)
            if rest.first == ">" { rest = rest.dropFirst() }
            rest = rest.drop(while: isBlank)
            if rest.startIndex == text.startIndex { return text }
            text = rest
        }
    }

    /// What Markdown takes for space in a line: no other kind is one.
    private static func isBlank(_ character: Character) -> Bool { character == " " || character == "\t" }

    private static func column(of index: Substring.Index, in line: Substring) -> Int {
        line[..<index].reduce(0) { $1 == "\t" ? ($0 / 4 + 1) * 4 : $0 + 1 }
    }
}
