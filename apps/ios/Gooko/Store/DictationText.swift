import Foundation

/// What dictation writes (`meant`) wherever it heard `heard`.
struct DictationCorrection: Codable, Sendable, Equatable, Identifiable {
    let heard: String
    let meant: String

    var id: String { heard }
}

/// What the host knows that the recognizer does not (`dictation.get`): words to expect, and a person's corrections.
struct DictationHints: Codable, Sendable, Equatable {
    var words: [String] = []
    var corrections: [DictationCorrection] = []

    /// What was heard, with the corrections in it. A longer one goes before a shorter one inside it, and what one wrote is
    /// not corrected again. A word in Latin letters is only replaced as a whole word.
    func corrected(_ text: String) -> String {
        var hits: [(range: Range<String.Index>, meant: String)] = []
        for correction in corrections where !correction.heard.isEmpty {
            var from = text.startIndex
            while let range = text.range(of: correction.heard, options: .caseInsensitive, range: from..<text.endIndex) {
                if Self.isWhole(range, in: text) { hits.append((range, correction.meant)) }
                from = range.upperBound
            }
        }
        hits.sort {
            $0.range.lowerBound == $1.range.lowerBound
                ? $0.range.upperBound > $1.range.upperBound : $0.range.lowerBound < $1.range.lowerBound
        }
        var result = ""
        var done = text.startIndex
        for hit in hits where hit.range.lowerBound >= done {
            result += text[done..<hit.range.lowerBound] + hit.meant
            done = hit.range.upperBound
        }
        return result + text[done...]
    }

    private static func isWhole(_ range: Range<String.Index>, in text: String) -> Bool {
        let cutsBefore =
            range.lowerBound > text.startIndex && text[range.lowerBound].isLatinWordPart
            && text[text.index(before: range.lowerBound)].isLatinWordPart
        let cutsAfter =
            range.upperBound < text.endIndex && text[range.upperBound].isLatinWordPart
            && text[text.index(before: range.upperBound)].isLatinWordPart
        return !cutsBefore && !cutsAfter
    }

    /// The correction to offer once `heard` was sent as `sent`: the first name the person put in for what was heard. A
    /// name is one of `words`, or one in Latin letters that was heard as Chinese; any other change is taken for a change of
    /// mind. Never for a word there is (`isWord`): it may be meant the next time, as "Google" beside "Gooko".
    func lesson(heard: String, sent: String, isWord: (String) -> Bool) -> DictationCorrection? {
        let before = Self.pieces(heard)
        let after = Self.pieces(sent)
        let edit = Edit(from: before, to: after)
        var found: [DictationCorrection?] = []
        for word in words {
            let name = Self.pieces(word)
            guard !name.isEmpty, name.count <= after.count else { continue }
            for start in 0...(after.count - name.count) where Array(after[start..<start + name.count]) == name {
                // Not where only a part of what was heard became the name.
                guard let from = edit.starts[start], let to = edit.ends[start + name.count], from < to else { continue }
                found.append(Self.correction(Self.text(of: before[from..<to], in: heard), word))
            }
        }
        for change in edit.changes {
            let was = Self.text(of: before[change.before], in: heard)
            let now = Self.text(of: after[change.after], in: sent)
            if now.contains(where: \.isLatinWordPart), now.allSatisfy(\.isASCII),
                !was.contains(where: \.isLatinWordPart)
            {
                found.append(Self.correction(was, now))
            }
        }
        return found.lazy.compactMap { $0 }.first { one in
            // Heard as another name of theirs: they meant the other one, it was not misheard.
            !(words + corrections.map(\.heard)).contains { $0.lowercased() == one.heard.lowercased() }
                && !isWord(one.heard)
        }
    }

    /// How one row of pieces became another.
    private struct Edit {
        private(set) var changes: [(before: Range<Int>, after: Range<Int>)] = []
        /// Where a stretch that starts, or ends, at a place in the new row did in the old one; none inside a change.
        private(set) var starts: [Int: Int] = [:]
        private(set) var ends: [Int: Int] = [:]

        init(from before: [Substring], to after: [Substring]) {
            var removed: Set<Int> = []
            var inserted: Set<Int> = []
            for step in after.difference(from: before) {
                switch step {
                case .remove(let offset, _, _): removed.insert(offset)
                case .insert(let offset, _, _): inserted.insert(offset)
                }
            }
            var (old, new) = (0, 0)
            mark(old, new)
            while old < before.count || new < after.count {
                let (oldStart, newStart) = (old, new)
                while removed.contains(old) { old += 1 }
                while inserted.contains(new) { new += 1 }
                if old > oldStart || new > newStart {
                    changes.append((oldStart..<old, newStart..<new))
                } else {
                    old += 1
                    new += 1
                }
                mark(old, new)
            }
        }

        private mutating func mark(_ old: Int, _ new: Int) {
            starts[new] = old
            if ends[new] == nil { ends[new] = old }
        }
    }

    /// Nil when what was heard is too short to be replaced wherever it comes up, or more than a name.
    private static func correction(_ heard: String, _ meant: String) -> DictationCorrection? {
        let heard = heard.trimmingCharacters(in: .whitespaces)
        let meant = meant.trimmingCharacters(in: .whitespaces)
        guard (2...20).contains(heard.count), (2...30).contains(meant.count), heard != meant,
            heard.allSatisfy({ $0.isLetter || $0.isNumber || $0 == " " }), Self.soundsAlike(heard, meant),
            meant.allSatisfy({ $0.isLetter || $0.isNumber || " .-+#".contains($0) })
        else { return nil }
        return DictationCorrection(heard: heard, meant: meant)
    }

    /// Several words in Latin letters are only a name misheard when they are spelled somewhat like it: "cloud code" for
    /// "Claude Code", not "the manager".
    private static func soundsAlike(_ heard: String, _ meant: String) -> Bool {
        guard heard.contains(" "), (heard + meant).allSatisfy(\.isASCII) else { return true }
        let letters = { (text: String) in Array(text.lowercased().filter { $0 != " " }) }
        let (from, to) = (letters(heard), letters(meant))
        var row = Array(0...to.count)
        for (i, letter) in from.enumerated() {
            var next = [i + 1]
            for j in to.indices { next.append(min(row[j + 1] + 1, next[j] + 1, row[j] + (letter == to[j] ? 0 : 1))) }
            row = next
        }
        return row[to.count] * 2 <= max(from.count, to.count)
    }

    private static func text(of pieces: ArraySlice<Substring>, in text: String) -> String {
        guard let first = pieces.first, let last = pieces.last else { return "" }
        return String(text[first.startIndex..<last.endIndex])
    }

    /// Words in Latin letters whole, everything else by the character; not the spaces and marks between, which a person
    /// also puts in beside a name.
    private static func pieces(_ text: String) -> [Substring] {
        var pieces: [Substring] = []
        var start = text.startIndex
        while start < text.endIndex {
            var end = text.index(after: start)
            if text[start].isLatinWordPart {
                while end < text.endIndex, text[end].isLatinWordPart { end = text.index(after: end) }
            }
            if !text[start].isWhitespace && !text[start].isPunctuation { pieces.append(text[start..<end]) }
            start = end
        }
        return pieces
    }
}

extension Character {
    fileprivate var isLatinWordPart: Bool { isASCII && (isLetter || isNumber) }
}
