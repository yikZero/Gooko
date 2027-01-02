import Foundation
import OSLog

/// A message that left where it was written, and that the host has not answered for yet. What it takes to send it again
/// under its key, and to put it back.
struct OutgoingMessage: Codable, Sendable, Equatable {
    var key = UUID().uuidString
    let conversation: String
    var sentAt = Date()
    var mode = ChatSendMode.prompt
    /// As it was written, blanks at its ends too.
    let text: String
    var files: [FileObject] = []
    var quote: MessageQuote?
    /// The card it answers (a reply on a notification); otherwise it is a message.
    var question: PushQuestion?
    /// Its person sent it again while it was in doubt. That took its words out of the draft, whoever had put them there.
    var again: Bool?

    /// A "/" command may never become a message.
    var isSlashCommand: Bool { message.hasPrefix("/") }
    var message: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
    var answers: [AnsweredItem] {
        question.map { [AnsweredItem(header: $0.header, question: $0.question, answer: text)] } ?? []
    }

    var command: Command {
        if let question { return .answer(request: question.request, answers: answers) }
        let fileIds = files.isEmpty ? nil : files.map { FileInputSpec(id: $0.id, name: $0.name) }
        return switch mode {
        case .prompt: .prompt(message: message, fileIds: fileIds, quote: quote)
        case .steer: .steer(message: message, fileIds: fileIds, quote: quote)
        case .followUp: .followUp(message: message, fileIds: fileIds, quote: quote)
        }
    }

    /// The same words, files and quote are the same message (`RetryKey`).
    static func signature(_ text: String, _ files: [FileObject], _ quote: MessageQuote?) -> String {
        ([text] + files.map { "\($0.id):\($0.name)" } + (quote.map { [$0.text] } ?? [])).joined(separator: "\u{0}")
    }
}

/// The messages on their way, oldest first, on disk from before they leave the composer until the host has them or they
/// are back in it: the system may end the app in between, and then they are nowhere else.
@MainActor
final class Outbox {
    /// The app's own; a reply on a notification, which has no `AppState`, leaves its message here too.
    static let shared = Outbox(
        file: FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first?
            .appending(path: "Gooko/outbox-v1.json"))

    private static let logger = Logger(subsystem: AppIdentity.bundleID, category: "outbox")

    private(set) var messages: [OutgoingMessage] = []
    /// One was left here by something other than the `AppState` that sends them.
    var onLeft: (() -> Void)?
    private let file: URL?

    /// Without a file it is in memory only.
    init(file: URL? = nil) {
        self.file = file
        guard let file, let data = try? Data(contentsOf: file) else { return }
        messages = (try? JSONDecoder().decode([OutgoingMessage].self, from: data)) ?? []
    }

    func holds(_ key: String) -> Bool { messages.contains { $0.key == key } }

    func add(_ message: OutgoingMessage) {
        guard !holds(message.key) else { return }
        messages.append(message)
        save()
    }

    /// For the app to send, when it is there.
    func leave(_ message: OutgoingMessage) {
        add(message)
        onLeft?()
    }

    func remove(_ key: String) {
        guard holds(key) else { return }
        messages.removeAll { $0.key == key }
        save()
    }

    func clear() {
        messages = []
        save()
    }

    private func save() {
        guard let file else { return }
        do {
            guard !messages.isEmpty else {
                if FileManager.default.fileExists(atPath: file.path) { try FileManager.default.removeItem(at: file) }
                return
            }
            try FileManager.default.createDirectory(
                at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try JSONEncoder().encode(messages).write(
                to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        } catch {
            Self.logger.error(
                "Failed to keep the messages on their way: \(error.localizedDescription, privacy: .public)")
        }
    }
}

extension ComposerDraftStore {
    /// One text under another in the same draft.
    public static func joined(_ first: String, _ second: String) -> String {
        let blank = { (text: String) in text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        if blank(first) { return second }
        if blank(second) { return first }
        var head = first[...]
        while head.last?.isWhitespace == true { head.removeLast() }
        return "\(head)\n\n\(second)"
    }

    /// Those of the message's files that are not in the tray yet, each once.
    static func files(of item: QueuedMessage, notIn tray: [StagedAttachment]) -> [FileObject] {
        var held = Set(tray.compactMap(\.uploadedFile?.id))
        return (item.files ?? []).filter { held.insert($0.id).inserted }
    }

    /// Whether a message can hold what is attached to the draft and this one's files too.
    func hasRoom(for item: QueuedMessage, in key: String, maxFiles: Int) -> Bool {
        let tray = attachments(for: key)
        let added = Self.files(of: item, notIn: tray).count
        return added == 0 || tray.count + added <= maxFiles
    }

    /// A message that did not go is back before whatever was written or came back meanwhile. `attachments`: as they were
    /// in the tray. On disk when it returns, as the outbox lets go of it next.
    func putBack(_ message: OutgoingMessage, attachments: [StagedAttachment], limits: UploadLimits) {
        let key = message.conversation
        let held = quote(for: key)
        // A draft replies to one passage: another one stands above its words.
        let ofAnother = held == nil || held == message.quote ? nil : message.quote?.passage
        let text = Self.joined(Self.joined(ofAnother ?? "", message.text), text(for: key))
        replaceText(text, for: key)
        if held == nil { setQuote(message.quote, for: key) }
        let current = self.attachments(for: key)
        let missing = attachments.filter { item in !current.contains { $0.uploadedFile?.id == item.uploadedFile?.id } }
        let room = limits.room(beside: current)
        if !missing.isEmpty, room > 0 { setAttachments(Array(missing.prefix(room)) + current, for: key) }
        flush()
    }
}
