import NaturalLanguage
import UIKit

/// Whether something heard is a word people say, like "Google" or "谷歌". A correction must not take it away: only what
/// nobody would write, like "购酷", can stand for something else. `nil` is when the system cannot tell.
@MainActor
enum EverydayWord {
    static func isOne(_ heard: String, dictionary: String = "en_US") -> Bool? {
        let heard = heard.trimmingCharacters(in: .whitespaces)
        guard !heard.isEmpty else { return false }
        // Latin letters, with accents or without.
        if heard.unicodeScalars.allSatisfy({ $0.value < 0x250 }) {
            // Of two words it cannot tell whether they go together: that is left to the person.
            guard !heard.contains(" ") else { return false }
            return isSpelledRight(heard, in: dictionary)
        }
        // The tokenizer knows Chinese words, and takes what is none apart, but not what reads like a foreign name.
        return chineseWords(heard).count == 1 && !isForeignName(heard)
    }

    /// Also words that only go together, like "这个项目" or "他的": what a person puts another name in place of was not
    /// always misheard. A name that was is taken apart into single characters, most of them.
    static func isSaid(_ heard: String, dictionary: String = "en_US") -> Bool? {
        let one = isOne(heard, dictionary: dictionary)
        guard one == false else { return one }
        guard !heard.unicodeScalars.allSatisfy({ $0.value < 0x250 }), !isForeignName(heard) else { return false }
        let words = chineseWords(heard)
        return words.count * 2 <= heard.count || words.contains { smallWords.contains($0) }
    }

    /// Like "维赛尔", which the tokenizer takes for a word: three or more of the characters foreign names are written with.
    private static func isForeignName(_ word: String) -> Bool {
        word.count > 2 && word.allSatisfy(nameCharacters.contains)
    }

    private static let nameCharacters = Set(
        "阿艾奥巴贝比彼波伯布查达戴德迪蒂多尔法菲费弗夫福盖戈格古哈赫亨霍基吉加贾杰卡凯坎科克肯库拉莱兰朗劳勒雷里利丽莉卢鲁伦罗洛马麦曼梅蒙米莫穆纳奈内尼诺欧帕佩皮普奇琼瑞萨赛桑莎史斯苏塔泰汤特图托瓦威韦维温沃乌西希谢休雅亚伊尤泽詹"
    )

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

    /// `UITextChecker` finds no mistake in any word at all when it has no such dictionary, and while the dictionary still
    /// loads: the first text field typed in starts that, for the whole app, and it is not done before the main thread is
    /// free. So "no mistake" counts only when it does find the one in what is no word.
    private static func isSpelledRight(_ word: String, in dictionary: String) -> Bool? {
        if hasMistake(word, in: dictionary) && hasMistake(word.capitalized, in: dictionary) { return false }
        return hasMistake("xqzvkj", in: dictionary) ? true : nil
    }

    private static func hasMistake(_ word: String, in dictionary: String) -> Bool {
        UITextChecker().rangeOfMisspelledWord(
            in: word, range: NSRange(location: 0, length: word.utf16.count), startingAt: 0, wrap: false,
            language: dictionary
        ).location != NSNotFound
    }
}
