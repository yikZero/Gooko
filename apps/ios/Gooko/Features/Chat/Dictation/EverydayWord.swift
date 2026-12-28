import NaturalLanguage
import UIKit

/// Whether something heard is a word people say, like "Google" or "谷歌". A correction must not take it away: only what
/// nobody would write, like "购酷", can stand for something else.
@MainActor
enum EverydayWord {
    static func isOne(_ heard: String) -> Bool {
        let heard = heard.trimmingCharacters(in: .whitespaces)
        guard !heard.isEmpty else { return false }
        if heard.allSatisfy(\.isASCII) {
            // Of two words it cannot tell whether they go together: that is left to the person.
            guard !heard.contains(" ") else { return false }
            return isSpelledRight(heard) || isSpelledRight(heard.capitalized)
        }
        // The tokenizer knows Chinese words, and takes what is none apart.
        let tokenizer = NLTokenizer(unit: .word)
        tokenizer.setLanguage(.simplifiedChinese)
        tokenizer.string = heard
        return tokenizer.tokenRange(at: heard.startIndex) == heard.startIndex..<heard.endIndex
    }

    private static func isSpelledRight(_ word: String) -> Bool {
        UITextChecker().rangeOfMisspelledWord(
            in: word, range: NSRange(location: 0, length: word.utf16.count), startingAt: 0, wrap: false,
            language: "en_US"
        ).location == NSNotFound
    }
}
