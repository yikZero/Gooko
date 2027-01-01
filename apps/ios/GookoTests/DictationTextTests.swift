import Foundation
import Testing

@testable import Gooko

@Suite("What dictation writes")
struct DictationTextTests {
    private func hints(_ pairs: [(String, String)], words: [String] = []) -> DictationHints {
        DictationHints(words: words, corrections: pairs.map { DictationCorrection(heard: $0.0, meant: $0.1) })
    }

    @Test("Reads the host's answer")
    func readsTheHostsAnswer() throws {
        struct Sample: Decodable {
            let name: String
            let message: JSONValue
        }
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(
            "../../../test/fixtures/protocol-samples.json")
        let samples = try JSONDecoder().decode([Sample].self, from: Data(contentsOf: file))
        let result = try #require(samples.first { $0.name == "response, dictation" }?.message["result"])
        let read = try JSONDecoder().decode(DictationHints.self, from: JSONEncoder().encode(result))
        #expect(read == hints([("购酷", "Gooko")], words: ["Gooko", "李雷", "Claude Code"]))
    }

    @Test("A correction takes a whole word, the longest first, and is not corrected again")
    func corrects() {
        let hints = hints([("cloud", "Claude"), ("cloud code", "Claude Code"), ("购酷", "Gooko"), ("Gooko", "never")])
        #expect(hints.corrected("用 Cloud Code 改购酷，再看 cloud") == "用 Claude Code 改Gooko，再看 Claude")
        #expect(hints.corrected("icloud 和 cloudy 不动") == "icloud 和 cloudy 不动")
        #expect(DictationHints().corrected("原样") == "原样")
    }

    @Test(
        "Offers a correction for a name that was put right",
        arguments: [
            ("打开购酷看一下", "打开 Gooko 看一下，顺便发版", "购酷", "Gooko"),
            ("让李磊看看", "让李雷看看", "李磊", "李雷"),
            ("ask guco about it", "ask Gooko about it", "guco", "Gooko"),
            ("用 cloud code 改", "用 Claude Code 改", "cloud code", "Claude Code"),
            ("部署到维赛尔", "部署到 Vercel", "维赛尔", "Vercel"),
            ("用guco改", "用 Gooko 改", "guco", "Gooko"),
            ("用cloud code改", "用 Claude Code 改", "cloud code", "Claude Code"),
            ("ask guco about it", "ask Gooko, about it", "guco", "Gooko"),
        ])
    func learns(heard: String, sent: String, from: String, to: String) {
        let hints = hints([], words: ["Gooko", "李雷", "Claude Code"])
        #expect(
            hints.lesson(heard: heard, sent: sent, isWord: { _ in false })
                == DictationCorrection(heard: from, meant: to))
    }

    @Test(
        "A change of mind is no correction",
        arguments: [
            ("明天开会", "后天开会"),
            ("meet on Monday", "meet on Tuesday"),
            ("问李雷", "问 Gooko"),
            ("他说好", "Vercel 说好"),
            ("看一下", "看一下"),
            ("都删掉", ""),
            ("ask the manager", "ask Gooko"),
        ])
    func ignoresOtherEdits(heard: String, sent: String) {
        #expect(hints([], words: ["Gooko", "李雷"]).lesson(heard: heard, sent: sent, isWord: { _ in false }) == nil)
    }

    @Test("One there is already is not offered again")
    func knowsWhatItKnows() {
        #expect(
            hints([("购酷", "Goku")], words: ["Gooko"]).lesson(heard: "打开购酷", sent: "打开 Gooko", isWord: { _ in false })
                == nil)
    }

    @Test("A word people say is never offered: it may be meant the next time")
    func leavesWordsAlone() {
        #expect(
            hints([], words: ["Gooko"]).lesson(heard: "打开 Google", sent: "打开 Gooko", isWord: { $0 == "Google" }) == nil)
        // The one they use themselves, however it was heard.
        let both = hints([], words: ["Gooko", "Google"])
        #expect(both.lesson(heard: "打开 google", sent: "打开 Gooko", isWord: { _ in false }) == nil)
    }

    @MainActor
    @Test("Tells a word people say from one that was only misheard")
    func knowsEverydayWords() async {
        // Another test that types may have the system still loading its dictionary.
        await waitUntil { EverydayWord.isOne("Google") != nil }
        for word in ["Google", "google", "cloud", "谷歌", "工具", "发布"] {
            #expect(EverydayWord.isOne(word) == true, "\(word)")
        }
        for word in ["guco", "gükö", "购酷", "维赛尔", "cloud code"] {
            #expect(EverydayWord.isOne(word) == false, "\(word)")
        }
        for words in ["谷歌", "这个项目", "他的项目", "昨天的会"] { #expect(EverydayWord.isSaid(words) == true, "\(words)") }
        for name in ["购酷", "狗库", "维赛尔", "韦尔塞", "李磊", "张晓明", "克劳德", "cloud code"] {
            #expect(EverydayWord.isSaid(name) == false, "\(name)")
        }
    }

    @MainActor
    @Test("A misheard name does not pass for a word people say when the system cannot check its spelling")
    func cannotTellWithoutADictionary() {
        // The system then finds no mistake in anything, just as while it still loads the one it has.
        #expect(EverydayWord.isOne("guco", dictionary: "xx_YY") == nil)
        #expect(EverydayWord.isSaid("guco", dictionary: "xx_YY") == nil)
        #expect(EverydayWord.isOne("谷歌", dictionary: "xx_YY") == true)
    }
}
