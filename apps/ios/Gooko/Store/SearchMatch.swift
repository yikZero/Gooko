import Foundation

/// What a search finds in a text, for the search without a connection (`HistoryCacheStore.searchLocal`): the same rule
/// as `src/shared/search-match.ts`, which the server's index and the desktop app have. All run
/// test/fixtures/search-match.json.
struct SearchMatch {
    /// A word the server's index has to have: `prefix` takes the words that begin with it too.
    struct Clause: Hashable {
        let text: String
        let prefix: Bool
    }

    /// All of them, each at the start of a word. None for a query without a letter or digit (`🎉`, `，`).
    let clauses: [Clause]
    /// All of them, in lower case, anywhere in the text. They are also what is marked in it.
    let terms: [String]
    private let tests: [Test]

    private struct Test {
        /// As the index reads it, in UTF-8, to look for in a stored text before reading that one.
        let bytes: [UInt8]
        let isCJK: Bool
        let pattern: NSRegularExpression
    }

    private static let cjk = #"\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}"#
    /// What the index takes as part of a word, CJK aside: those runs are words of their own.
    private static let word = "[[\\p{L}\\p{N}\\p{Co}\\-_#]--[\(cjk)]]"
    private static let cjkRun = regex("[\(cjk)]+")
    private static let betweenWords = regex(#"[^\p{L}\p{N}\-_#]+"#)
    private static let aroundPiece = regex(#"^[^\p{L}\p{N}#]+|[^\p{L}\p{N}]+$"#)
    private static let maxClauses = 20

    private static func regex(_ pattern: String) -> NSRegularExpression {
        try! NSRegularExpression(pattern: pattern)
    }

    init(_ query: String) {
        var clauses: [Clause] = []
        var terms: [String] = []
        func add(_ text: String, prefix: Bool) {
            let clause = Clause(text: text, prefix: prefix)
            if clauses.count < Self.maxClauses, !clauses.contains(clause) { clauses.append(clause) }
        }
        func addWords(_ segment: String) {
            let words = Self.betweenWords.stringByReplacingMatches(
                in: segment, range: segment.utf16Range, withTemplate: " ")
            for word in words.split(separator: " ") { add(String(word), prefix: word.utf16.count >= 2) }
        }
        func trimmed(_ piece: String) -> String {
            Self.aroundPiece.stringByReplacingMatches(in: piece, range: piece.utf16Range, withTemplate: "")
        }

        let folded = Self.foldWidth(String(query.trimmingCharacters(in: .whitespacesAndNewlines).prefix(200)))
        for part in folded.split(whereSeparator: \.isWhitespace).prefix(8).map(String.init) {
            // A word with CJK in it is checked piece by piece, the punctuation between them dropped, as the clauses are.
            // Any other word as typed.
            let text = part as NSString
            var pieces: [String] = []
            var cursor = 0
            for run in Self.cjkRun.matches(in: part, range: part.utf16Range).map(\.range) {
                let before = text.substring(with: NSRange(location: cursor, length: run.location - cursor))
                addWords(before)
                pieces += [trimmed(before), text.substring(with: run)]
                // One character begins a piece of two, or is the last one by itself.
                if run.length == 1 { add(text.substring(with: run), prefix: true) }
                for at in 0..<(run.length - 1) {
                    add(text.substring(with: NSRange(location: run.location + at, length: 2)), prefix: false)
                }
                cursor = NSMaxRange(run)
            }
            let rest = text.substring(from: cursor)
            addWords(rest)
            if cursor > 0 { pieces.append(trimmed(rest)) }
            terms += (cursor > 0 ? pieces.filter { !$0.isEmpty } : [part]).map(Self.lowercased)
        }
        self.clauses = clauses
        self.terms = terms
        // A rare character has two UTF-16 units (`𠮷`), and the index a piece from the middle of it: in a text it is nowhere.
        tests = clauses.filter { !$0.text.unicodeScalars.contains("\u{FFFD}") }.map { clause in
            let text = Self.indexed(clause.text)
            let literal = NSRegularExpression.escapedPattern(for: text)
            let isCJK = Self.cjkRun.firstMatch(in: text, options: .anchored, range: text.utf16Range) != nil
            let whole = "(?<!\(Self.word))\(literal)\(clause.prefix ? "" : "(?!\(Self.word))")"
            return Test(bytes: Array(text.utf8), isCJK: isCJK, pattern: Self.regex(isCJK ? literal : whole))
        }
    }

    /// Whether a text is one the server's index would find.
    func matches(_ text: String) -> Bool {
        if clauses.isEmpty {
            return !terms.isEmpty && terms.allSatisfy { text.range(of: $0, options: .literal) != nil }
        }
        let hay = Self.indexed(text)
        guard tests.allSatisfy({ $0.pattern.firstMatch(in: hay, range: hay.utf16Range) != nil }) else { return false }
        let lower = Self.foldWidth(Self.lowercased(text))
        var plain: String?
        return terms.allSatisfy { term in
            if lower.range(of: term, options: .literal) != nil { return true }
            let folded = plain ?? Self.withoutDiacritics(lower)
            plain = folded
            let word = Self.withoutDiacritics(term)
            return word.isEmpty || folded.range(of: word, options: .literal) != nil
        }
    }

    /// Whether `matches` can be true for a text whose lower-case form is in `fold` (UTF-8): it tells almost every other
    /// one without making a `String` of it.
    func mayMatch(fold: UnsafeRawBufferPointer) -> Bool {
        var hasOtherForms: Bool?
        return tests.allSatisfy { test in
            if memmem(fold.baseAddress, fold.count, test.bytes, test.bytes.count) != nil { return true }
            if test.isCJK { return false }
            let other = hasOtherForms ?? Self.hasOtherForms(fold)
            hasOtherForms = other
            return other
        }
    }

    /// A full-width or an accented letter, by its first bytes: U+00C0–U+033F, U+1Exx, U+212x and U+FF0x–U+FF7x. And a sigma.
    private static func hasOtherForms(_ utf8: UnsafeRawBufferPointer) -> Bool {
        for at in utf8.indices.dropLast() {
            switch (utf8[at], utf8[at + 1]) {
            case (0xC3...0xCC, _), (0xCF, 0x82...0x83), (0xE1, 0xB8...0xBB), (0xE2, 0x84), (0xEF, 0xBC...0xBD):
                return true
            default: continue
            }
        }
        return false
    }

    /// As `toLowerCase` has it, which ends a word with `ς`; `String.lowercased()` always writes `σ`.
    private static func lowercased(_ text: String) -> String {
        text.lowercased(with: Locale(identifier: "und"))
    }

    /// Full-width letters and digits as ASCII, one UTF-16 unit for one so offsets stay put.
    static func foldWidth(_ text: String) -> String {
        mapScalars(text) { scalar in
            switch scalar.value {
            case 0xFF10...0xFF19, 0xFF21...0xFF3A, 0xFF41...0xFF5A:
                String(Character(Unicode.Scalar(scalar.value - 0xFEE0)!))
            default: nil
            }
        }
    }

    /// As the index reads a text: case, width and the accents of Latin letters make no difference.
    private static func indexed(_ text: String) -> String {
        mapScalars(foldWidth(lowercased(text))) { scalar in
            switch scalar.value {
            case 0xC0...0x24F, 0x1E00...0x1EFF, 0x212A...0x212B, 0x300...0x331:
                String(
                    String.UnicodeScalarView(
                        String(Character(scalar)).decomposedStringWithCanonicalMapping.unicodeScalars.filter {
                            $0.properties.generalCategory != .nonspacingMark
                        }))
            default: nil
            }
        }
    }

    private static func withoutDiacritics(_ text: String) -> String {
        String(
            String.UnicodeScalarView(
                text.decomposedStringWithCanonicalMapping.unicodeScalars.filter { !$0.properties.isDiacritic }))
    }

    /// `text` with the characters `change` has others for; itself when there is none.
    private static func mapScalars(_ text: String, _ change: (Unicode.Scalar) -> String?) -> String {
        var changed = String.UnicodeScalarView()
        var any = false
        for scalar in text.unicodeScalars {
            if scalar.value >= 0xC0, let other = change(scalar) {
                any = true
                changed.append(contentsOf: other.unicodeScalars)
            } else {
                changed.append(scalar)
            }
        }
        return any ? String(changed) : text
    }
}

extension String {
    fileprivate var utf16Range: NSRange { NSRange(location: 0, length: utf16.count) }
}
