import Foundation
import Testing

@testable import Gooko

struct ReplySenderTests {
    private static let url = "wss://192.168.1.10:4801"
    private static let welcome = #"{"t":"welcome","conversations":[],"projects":[],"badge":2}"#
    private let pairing = StoredPairing(urls: [url], fp: "fp", token: "token", deviceId: "phone", lastGoodURL: url)

    /// `giveUpAfter`: long where an answer comes, so that a busy simulator does not turn it into "not sent".
    private func send(
        answers: [String], answering question: PushQuestion? = nil, welcome: String = welcome,
        askAgainAfter: Duration = .milliseconds(50),
        giveUpAfter: Duration = .seconds(600)
    ) async -> (ReplySender.Outcome, [[String: Any]]) {
        let dialer = MockDialer(behaviors: [Self.url: .succeedAfter(.zero, incoming: [welcome] + answers)])
        let sender = ReplySender(
            connection: GookoConnection(dialer: dialer), askAgainAfter: askAgainAfter, giveUpAfter: giveUpAfter)
        let outcome = await sender.send("On it", to: "main_a", answering: question, over: pairing, key: "k1")
        let sent = dialer.createdSockets.flatMap(\.sentTexts).compactMap {
            try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any]
        }
        return (outcome, sent)
    }

    @Test func aReplyReadsTheConversationThenSendsTheMessage() async {
        // Asked again at once: as on a slow phone, where the time to ask again is over before the welcome is read.
        let (outcome, sent) = await send(
            answers: [#"{"t":"ack","key":"k1","status":"accepted"}"#], askAgainAfter: .microseconds(1))
        // The server's own count, which leaves out the conversation said to be on screen.
        #expect(outcome == .sent(badge: 2))
        #expect(sent.first?["conversationId"] as? String == "main_a")
        #expect(sent.prefix(3).map { $0["t"] as? String } == ["hello", "request", "command"])
        // The server takes a read only from a device someone is at.
        #expect(sent.first?["state"] as? String == "focused")
        #expect(sent.dropFirst().first?["method"] as? String == "conversations.markRead")
        #expect(sent.dropFirst(2).first?["conversation"] as? String == "main_a")
    }

    @Test func aServerThatSaysNoCountLeavesTheIconAsItIs() async {
        let (outcome, _) = await send(
            answers: [#"{"t":"ack","key":"k1","status":"accepted"}"#],
            welcome: #"{"t":"welcome","conversations":[],"projects":[]}"#)
        #expect(outcome == .sent(badge: nil))
    }

    @Test func withoutAnAnswerItAsksAgainUnderTheSameKeyThenSaysNotSent() async {
        let (outcome, sent) = await send(answers: [], giveUpAfter: .seconds(2))
        #expect(outcome == .notSent(reason: nil))
        let commands = sent.filter { $0["t"] as? String == "command" }
        #expect(commands.count > 1)
        #expect(commands.allSatisfy { $0["key"] as? String == "k1" })
    }

    @Test func aRefusedReplyIsNotSent() async {
        let (outcome, _) = await send(answers: [#"{"t":"ack","key":"k1","status":"failed","error":"archived"}"#])
        #expect(outcome == .notSent(reason: "archived"))
    }

    @Test func whatIsWrittenOnAQuestionAnswersItsCardAndIsNoMessage() async throws {
        let question = PushQuestion(
            request: "call_1", header: "Git", question: "Which branch?", options: ["main", "dev"])
        let (_, sent) = await send(answers: [#"{"t":"ack","key":"k1","status":"accepted"}"#], answering: question)
        let command = try #require(sent.first { $0["t"] as? String == "command" }?["command"] as? [String: Any])
        #expect(command["type"] as? String == "answer")
        #expect(command["request"] as? String == "call_1")
        #expect(
            command["answers"] as? [[String: String]] == [
                ["header": "Git", "question": "Which branch?", "answer": "On it"]
            ])
    }

    @Test func aNumberNamesTheChoiceTheNotificationListsUnderIt() {
        func answer(_ written: String, _ options: [String]) -> String {
            PushQuestion(request: "call_1", question: "How many?", options: options).answer(written: written)
        }
        #expect(answer("2", ["main", "dev"]) == "dev")
        let words = ["0", "3", "-1", "+1", "2 please"]
        #expect(words.map { answer($0, ["main", "dev"]) } == words)
        #expect(answer("2", ["3", "2"]) == "2", "a choice's own words come first")
    }
}
