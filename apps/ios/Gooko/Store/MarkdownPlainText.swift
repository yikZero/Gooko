import Foundation

/// Markdown as the words a reader sees, for what this app makes a text of itself: its offline search
/// (`HistoryCacheStore`) and a quoted reply. The same rule as `src/shared/markdown-text.ts`, which makes the server's
/// index and the desktop's; both run test/fixtures/markdown-text.json. Only prose loses its marks: fenced code, code
/// spans, escaped characters and addresses stay as written. The one-line previews of messages come from the server
/// (src/shared/plain-preview.ts).
public enum MarkdownPlainText {
    private static func regex(_ pattern: String, _ options: NSRegularExpression.Options = []) -> NSRegularExpression {
        try! NSRegularExpression(pattern: pattern, options: options)
    }

    /// A line across, or the row under a table's head.
    private static let rule = regex(
        #"^(?:\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)+\|?|(?:[-*_][ \t]*){3,})$"#)
    /// An escaped character, or a code span: a run of backticks up to the next run of as many.
    private static let escapeOrCode = regex(
        #"\\([\\`*_{}\[\]()#+\-.!|>~])|(?<!`)(`+)(?!`)(.*?[^`])\2(?!`)"#)
    private static let lineBreakOrTag = regex(
        #"<br\s*/?>|</?(?:details|summary|sup|sub|kbd|mark|span|div|p|strong|em|b|i|code|pre|del|ins)\b[^<>]*>"#,
        [.caseInsensitive])
    /// Where a link or picture goes: an address, or one in `<…>` for a path with spaces, and a title in quotes after it.
    private static let linkTarget =
        #"(?:<([^<>\n]*)>|((?:[^()\s]|\([^()\s]*\))*))(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'))?"#
    private static let image = regex(#"!\[([^\[\]]*)\]\("# + linkTarget + #"\)"#)
    private static let link = regex(#"\[([^\[\]]*)\]\("# + linkTarget + #"\)"#)
    /// In `<…>`, or bare up to a mark that closes emphasis around it.
    private static let address = regex(
        #"<(https?://[^\s<>]+)>|https?://[^\s<>*~|]*[^\s<>*~|_]"#, [.caseInsensitive])
    private static let blockMark = regex(
        #"^(?:>[ \t]*)*(?:#{1,6}[ \t]+|[-*+][ \t]+(?:\[[ xX]\][ \t]+)?|>[ \t]*)"#)
    private static let tableRow = regex(#"^\|(.+)\|$"#)
    /// A mark looks 1,000 characters ahead for the one that closes it: a long line of code nobody fenced has many that
    /// nothing closes. `*` and `_` inside a word are part of it (`2*3*4`, `snake_case_name`). Letters are ASCII, as in JavaScript: a mark
    /// beside a Chinese character stands beside no word.
    private static let emphasis: [(regex: NSRegularExpression, template: String)] = [
        (regex(#"(\*\*\*|\*\*|~~)(?=\S)(.{0,1000}?\S)\1"#), "$2"),
        (regex(#"(^|[^A-Za-z0-9_*])\*(?=[^\s*])([^*]*[^\s*])\*(?=[^A-Za-z0-9_*]|$)"#), "$1$2"),
        // `__init__` typed without backticks is a name: the bubble shows it as typed, and a model writes bold with `**`.
        (
            regex(
                #"(^|[^A-Za-z0-9_])(?!__[A-Za-z][A-Za-z0-9_]*__(?:[^A-Za-z0-9_]|$))(_{1,3})(?=[^\s_])(.{0,1000}?[^\s_])\2(?=[^A-Za-z0-9_]|$)"#
            ), "$1$3"
        ),
    ]
    private static let marks: Set<Character> = ["\\", "`", "<", "[", "|", "*", "_", "~", "#", ">", "-", "+"]

    /// Its words on one line.
    public static func strip(_ raw: String) -> String {
        lines(raw).split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    /// Its words, with the line breaks kept and fenced code without its fences.
    public static func lines(_ raw: String) -> String {
        let text = raw.prefix(16_384).replacingOccurrences(of: "\r\n", with: "\n")
        var open: String?
        var out: [String] = []
        for line in text.components(separatedBy: "\n") {
            let inside = open != nil
            open = MarkdownFences.next(open, line)
            if inside != (open != nil) { continue }
            if inside {
                out.append(line)
                continue
            }
            let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
            if rule.firstMatch(in: trimmed, range: trimmed.whole) == nil { out.append(proseLine(trimmed)) }
        }
        return out.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func proseLine(_ line: String) -> String {
        guard line.contains(where: marks.contains) else { return line }
        // What is not Markdown is taken out while the marks go: a private-use character, its number, the same again.
        var held: [String] = []
        func restore(_ text: String) -> String {
            guard !held.isEmpty else { return text }
            return replacing(heldMark, in: text) { match, ns in
                // The text may hold such marks of its own.
                guard let index = Int(ns.substring(with: match.range(at: 1))), held.indices.contains(index) else {
                    return ""
                }
                return held[index]
            }
        }
        func hold(_ text: String) -> String {
            held.append(restore(text))
            return "\u{F0000}\(held.count - 1)\u{F0000}"
        }
        var text = replacing(escapeOrCode, in: line) { match, ns in
            match.range(at: 1).location != NSNotFound
                ? hold(ns.substring(with: match.range(at: 1)))
                : hold(ns.substring(with: match.range(at: 3)).trimmingCharacters(in: .whitespaces))
        }
        text = replacing(lineBreakOrTag, in: text) { _, _ in " " }
        text = replacing(image, in: text) { match, ns in ns.substring(with: match.range(at: 1)) }
        text = replacing(link, in: text) { match, ns in
            let label = ns.substring(with: match.range(at: 1))
            let address = match.range(at: match.range(at: 2).location == NSNotFound ? 3 : 2)
            return label.allSatisfy(\.isWhitespace) ? ns.substring(with: address) : label
        }
        text = replacing(address, in: text) { match, ns in
            hold(ns.substring(with: match.range(at: match.range(at: 1).location == NSNotFound ? 0 : 1)))
        }
        text = replacing(blockMark, in: text) { _, _ in "" }
        text = replacing(tableRow, in: text) { match, ns in
            ns.substring(with: match.range(at: 1)).split(separator: "|", omittingEmptySubsequences: false)
                .map { $0.trimmingCharacters(in: .whitespaces) }.joined(separator: " · ")
        }
        for (regex, template) in emphasis {
            text = regex.stringByReplacingMatches(in: text, range: text.whole, withTemplate: template)
        }
        return restore(text).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static let heldMark = regex(#"\x{F0000}([0-9]+)\x{F0000}"#)

    private static func replacing(
        _ regex: NSRegularExpression, in text: String, with word: (NSTextCheckingResult, NSString) -> String
    ) -> String {
        let matches = regex.matches(in: text, range: text.whole)
        guard !matches.isEmpty else { return text }
        let ns = text as NSString
        var out = ""
        var last = 0
        for match in matches {
            out += ns.substring(with: NSRange(location: last, length: match.range.location - last)) + word(match, ns)
            last = match.range.location + match.range.length
        }
        return out + ns.substring(from: last)
    }
}

extension String {
    fileprivate var whole: NSRange { NSRange(location: 0, length: utf16.count) }
}
