import Foundation

/// Sends one message, or the answer to a card, over a connection of its own, for a reply written on a notification: the app's connection may not
/// be there, or be asleep. It says `focused` on that conversation, as someone is at the phone reading it: the server takes
/// a read only from a device someone is at (src/push/reads.ts), and leaves the conversation out of the count it answers.
struct ReplySender: Sendable {
    enum Outcome: Sendable, Equatable {
        /// `badge`: the app icon's count without this conversation, as the server said; nil from one that does not say.
        case sent(badge: Int?)
        /// `reason`: the server's own words, when it was the server that refused.
        case notSent(reason: String?)
    }

    var connection = GookoConnection()
    /// A server that is busy (starting the assistant) or restarting is asked again under the same key: it answers from
    /// what it recorded, and never takes the message twice.
    var askAgainAfter: Duration = .seconds(4)
    /// The system gives a reply about 30 seconds.
    var giveUpAfter: Duration = .seconds(20)

    func send(
        _ text: String, to conversationId: String, answering question: PushQuestion? = nil, over pairing: StoredPairing,
        key: String = UUID().uuidString
    ) async -> Outcome {
        // As the answer, one the card no longer takes is refused; as a message it would start something new.
        let command: Command =
            if let question {
                .answer(
                    request: question.request,
                    answers: [AnsweredItem(header: question.header, question: question.question, answer: text)])
            } else { .prompt(message: text) }
        let message = ClientMessage.command(key: key, conversation: conversationId, command: command)
        let outcome = await withTaskGroup(of: Outcome.self) { group in
            group.addTask { await answer(to: message, key: key, about: conversationId) }
            group.addTask {
                try? await Task.sleep(for: giveUpAfter)
                return .notSent(reason: nil)
            }
            await connection.start(with: pairing, at: conversationId)
            let first = await group.next() ?? .notSent(reason: nil)
            group.cancelAll()
            return first
        }
        await connection.stop()
        return outcome
    }

    private func answer(to message: ClientMessage, key: String, about conversationId: String) async -> Outcome {
        var badge: Int?
        // Asking again starts once the message has been sent: from a clock of its own it could send the message as soon
        // as the connection is up, before the read.
        var askingAgain: Task<Void, Never>?
        defer { askingAgain?.cancel() }
        for await event in connection.events {
            switch event {
            case .message(.welcome(let welcome)):
                askingAgain?.cancel()
                badge = welcome.badge
                // The read first: it is about what was there before the reply.
                _ = await connection.send(
                    .request(
                        key: UUID().uuidString, method: .conversationsMarkRead, params: ["id": .string(conversationId)])
                )
                _ = await connection.send(message)
                askingAgain = Task {
                    while (try? await Task.sleep(for: askAgainAfter)) != nil {
                        _ = await connection.send(message)
                    }
                }
            case .message(.ack(let answered, let status, let reason, _, _))
            where answered == key && status != "restarting":
                return ["accepted", "duplicate"].contains(status) ? .sent(badge: badge) : .notSent(reason: reason)
            case .statusChanged(let status) where status.isTerminalError:
                return .notSent(reason: nil)
            default:
                continue
            }
        }
        return .notSent(reason: nil)
    }
}
