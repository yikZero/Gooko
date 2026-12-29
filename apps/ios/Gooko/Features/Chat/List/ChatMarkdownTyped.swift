import Foundation

/// What a person typed, read as Markdown without losing any of it (the desktop's `bubbleText.ts`; both run
/// test/fixtures/markdown-typed.json). A tag is text like any other, and what stands beside it is still Markdown; a line
/// that would define a link (`[1]: https://…`) and show nothing is text too, and `__init__` is a name.
extension ChatMarkdown {
    /// Left alone: code, what is escaped already, an address. To escape: `<` of a tag, `__` before a name. A picture
    /// without a description, which the parser drops, gets one: its site, or the file as it was typed.
    private static let mark = try! NSRegularExpression(
        pattern: #"(`+)[\s\S]*?\1|\\[\s\S]|<(?:https?:|mailto:)[^\s<>]*>|<[^\s<>@]+@[^\s<>]+>|<(?=[A-Za-z/!?])"#
            + #"|https?://[^\s<>]+|!\[\]\(([^()\[\]\s]+)\)"#
            + #"|(?<![A-Za-z0-9_])__(?=[A-Za-z][A-Za-z0-9_]*__(?![A-Za-z0-9_]))"#)
    private static let definition = try! NSRegularExpression(pattern: #"^( {0,3})\[(?=[^\]]+\]:)"#)

    static func typed(_ markdown: String) -> String {
        guard ["<", "]:", "__", "![]"].contains(where: markdown.contains) else { return markdown }
        var fences = MarkdownFences()
        return markdown.split(separator: "\n", omittingEmptySubsequences: false).map { line -> String in
            let line = String(line)
            // Indented this far it may be code, which shows a backslash; no block of HTML begins there.
            guard !fences.isCode(line), !line.hasPrefix("    "), !line.hasPrefix("\t") else { return line }
            let ns = line as NSString
            var out = ""
            var last = 0
            for match in mark.matches(in: line, range: NSRange(location: 0, length: ns.length)) {
                out += ns.substring(with: NSRange(location: last, length: match.range.location - last))
                let found = ns.substring(with: match.range)
                let picture = match.range(at: 2)
                if picture.location != NSNotFound {
                    let source = ns.substring(with: picture)
                    out += "![\(URL(string: source)?.host ?? source)](\(source))"
                } else {
                    out += found == "<" ? "\\<" : found == "__" ? "\\_\\_" : found
                }
                last = NSMaxRange(match.range)
            }
            out += ns.substring(from: last)
            return definition.stringByReplacingMatches(
                in: out, range: NSRange(location: 0, length: (out as NSString).length), withTemplate: "$1\\\\[")
        }.joined(separator: "\n")
    }

    /// The text of a message bubble. Marks around nothing (`1.`, `#`, `---` alone) are what the person meant to say.
    static func bubbleBlocks(_ text: String, style: Style) -> [ChatMarkdownBlock] {
        var style = style
        style.bubble = true
        let blocks = blocks(typed(text), style: style)
        let shows = blocks.contains { block in
            switch block {
            case .text(let text): text.string.contains { !$0.isWhitespace }
            case .rule, .image, .imageStrip: false
            case .code, .table: true
            }
        }
        return shows ? blocks : [.text(written(text, style: style))]
    }

    /// What a folded message needs of its text: all of it, or whole lines from the start of a very long one. The desktop's
    /// `foldedHead`.
    static func foldedHead(_ text: String) -> String {
        let most = 4000  // Far more than ten lines hold.
        let whole = text as NSString
        guard whole.length > most else { return text }
        let line = whole.range(of: "\n", options: .backwards, range: NSRange(location: 0, length: most))
        let end = line.location == NSNotFound ? most : max(line.location, 1)
        return whole.substring(to: whole.rangeOfComposedCharacterSequence(at: end).location)
    }
}
