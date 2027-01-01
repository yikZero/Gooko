/// `prompt`: while AI works it does what this person chose (`SelfInfo.midTurn`).
enum ChatSendMode: String, Codable {
    case prompt, steer
    case followUp = "follow_up"
}

/// What became of the last things sent from a chat. The conversation's and not the page's: the same chat can be open in
/// both tabs, and a message whose answer was lost goes again under its key from either.
struct ChatSends {
    /// For the composer's message, a quick prompt, "继续" and the answers to a card: each is sent on its own.
    var message = RetryKey()
    var quickPrompt = RetryKey()
    var goOn = RetryKey()
    var answer = RetryKey()
    /// How the composer's message was sent last: one whose answer was lost goes again the same way.
    var messageMode = ChatSendMode.prompt
    /// Why the last one did not go.
    var error: String?

    var hasLost: Bool { [message, quickPrompt, goOn, answer].contains(where: \.hasLost) }
}
