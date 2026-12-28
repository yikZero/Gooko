import NaturalLanguage
import UIKit

/// Whether something heard is a word people say, like "Google" or "谷歌". A correction must not take it away: only what
/// nobody would write, like "购酷", can stand for something else.
@MainActor
enum EverydayWord {
    static func isOne(_ heard: String) -> Bool {
        let heard = heard.trimmingCharacters(in: .whitespaces)
        guard !heard.isEmpty else { return false }
        // Latin letters, with accents or without.
        if heard.unicodeScalars.allSatisfy({ $0.value < 0x250 }) {
            // Of two words it cannot tell whether they go together: that is left to the person.
            guard !heard.contains(" ") else { return false }
            return isSpelledRight(heard) || isSpelledRight(heard.capitalized)
        }
        // The tokenizer knows Chinese words, and takes what is none apart, but not what reads like a foreign name.
        return chineseWords(heard).count == 1 && !isUnknownName(heard)
    }

    /// Also words that only go together, like "这个项目" or "他的": what a person puts another name in place of was not
    /// always misheard. A name that was is taken apart into single characters, most of them.
    static func isSaid(_ heard: String) -> Bool {
        if isOne(heard) { return true }
        guard !heard.unicodeScalars.allSatisfy({ $0.value < 0x250 }) else { return false }
        let words = chineseWords(heard)
        return words.count * 2 <= heard.count || words.contains { smallWords.contains($0) }
    }

    /// Like "维赛尔": a name by its characters, and none that people write.
    private static func isUnknownName(_ word: String) -> Bool {
        guard let known = NLEmbedding.wordEmbedding(for: .simplifiedChinese), !known.contains(word) else {
            return false
        }
        let tagger = NLTagger(tagSchemes: [.nameType])
        tagger.string = word
        tagger.setLanguage(.simplifiedChinese, range: word.startIndex..<word.endIndex)
        return tagger.tag(at: word.startIndex, unit: .word, scheme: .nameType).0 == .personalName
    }

    /// Of one character, and in no name.
    private static let smallWords: Set<String> = [
        "我", "你", "他", "她", "它", "这", "那", "的", "了", "是", "在", "和", "跟", "就", "都", "也", "不", "很", "把", "给", "让",
    ]

    private static func chineseWords(_ text: String) -> [String] {
        let tokenizer = NLTokenizer(unit: .word)
        tokenizer.setLanguage(.simplifiedChinese)
        tokenizer.string = text
        return tokenizer.tokens(for: text.startIndex..<text.endIndex).map { String(text[$0]) }
    }

    private static func isSpelledRight(_ word: String) -> Bool {
        UITextChecker().rangeOfMisspelledWord(
            in: word, range: NSRange(location: 0, length: word.utf16.count), startingAt: 0, wrap: false,
            language: "en_US"
        ).location == NSNotFound
    }
}
