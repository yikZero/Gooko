import Foundation

/// A command sent to the host, until it answers.
struct PendingCommand {
    let continuation: CheckedContinuation<CommandAckResult, Never>
    let conversation: String
    let command: Command
    let sentAt: Date
    /// Its place among those sent: they are asked about in that order.
    let order: Int
    /// Ends the wait on a connection that is there.
    var timeout: Task<Void, Never>?
}

extension Command {
    /// Whether it is sent again by itself when its answer was lost. What a person said means the same some minutes later;
    /// a Stop does not, as by then it can end another turn.
    var goesAgain: Bool { self != .abort }
}

/// A command without an answer has not failed: when a connection goes, its answer is what is lost as often as the
/// command. Only the host knows, so it is asked again under the same key, which it takes once, and until it has said so
/// the message stays on its way (`docs/guardrails/waiting-messages.md`, I8). It comes back when the host refused it, or
/// when it is old: then it does not go by itself any more.
extension AppState {
    /// Longer than a restart of the host (three minutes at most) or a ride between two stations; short enough that what goes
    /// by itself is still what the person is waiting for.
    static let goesAgainFor: TimeInterval = 5 * 60
    /// The hand-off can take minutes (the agent starting, a compaction first), not forever.
    private static let answersWithin: Duration = .seconds(16 * 60)

    /// `sentAt`: of one that was sent before this run of the app, which waits for the connection.
    public func sendCommand(
        conversation id: String, command: Command, key: String = UUID().uuidString, sentAt: Date? = nil
    ) async -> CommandAckResult {
        guard connectionStatus == .connected || sentAt != nil else {
            return .notSent(L10n.t("error.notConnected"))
        }
        let result = await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                settle(key, .unknown(L10n.t("error.supersededByRetry")))
                commandCount += 1
                pendingCommands[key] = PendingCommand(
                    continuation: continuation, conversation: id, command: command, sentAt: sentAt ?? Date(),
                    order: commandCount)
                if connectionStatus == .connected { ask([key]) } else { giveUpOnOld() }
            }
        } onCancel: {
            Task { @MainActor [weak self] in self?.settle(key, .unknown(L10n.t("error.waitCancelled"))) }
        }
        if result.failure == nil { noteAccepted(command, in: id) }
        return result
    }

    /// The one place where a command's wait ends.
    func settle(_ key: String, _ result: CommandAckResult) {
        guard let pending = pendingCommands.removeValue(forKey: key) else { return }
        pending.timeout?.cancel()
        pending.continuation.resume(returning: result)
    }

    func answered(_ key: String, status: String, error: String?) {
        switch status {
        case "accepted": settle(key, .accepted)
        case "duplicate": settle(key, .duplicate)
        case "restarting" where pendingCommands[key].map { $0.command.goesAgain && !isOld($0) } == true:
            // Still the old host (an update holds it before it restarts), and nothing was recorded: asked again shortly.
            Task { [weak self] in
                try? await Task.sleep(for: .seconds(2))
                self?.ask([key])
            }
        default: settle(key, .failed(error ?? L10n.t("error.commandFailed")))
        }
    }

    /// Stored in the conversation, they arrived, whatever became of their answers.
    func settleStored(in vm: ConversationViewModel) {
        if vm.sends.hasLost {
            let stored = vm.storedKeys
            for send in ChatSends.toldLater {
                // On its way again, it is that attempt's to say, and the draft is the next message.
                guard let key = vm.sends[keyPath: send].inDoubt, stored.contains(key), pendingCommands[key] == nil,
                    !sendingMessages.contains(key)
                else { continue }
                didArrive(send, in: vm)
            }
        }
        let mine = pendingCommands.filter { $0.value.conversation == vm.id }
        guard !mine.isEmpty else { return }
        for key in vm.storedKeys.intersection(mine.keys) { settle(key, .accepted) }
    }

    func commandsConnected() {
        asking = nil
        ask(pendingCommands.sorted { $0.value.order < $1.value.order }.map(\.key))
        for vm in viewModels.values { askWhatCame(in: vm) }
    }

    /// `forGood`: no connection comes by itself.
    func commandsDisconnected(forGood: Bool) {
        asking = nil
        for key in newestFirst(pendingCommands) {
            pendingCommands[key]?.timeout?.cancel()
            if pendingCommands[key]?.command.goesAgain == false {
                settle(key, .unknown(L10n.t("error.transport.disconnected")))
            } else if forGood {
                settle(key, .unknown(L10n.t("error.unconfirmed")))
            }
        }
        // A "/" command is not drawn as it is sent; now that it takes longer, it must not seem gone.
        for message in outbox.messages where pendingCommands[message.key] != nil { draw(message) }
    }

    /// The app says that it is offline: what is old by now, or gets old meanwhile, comes back, with what was sent after it
    /// to the same conversation. Not before it says so: on the way back into the app the connection is a moment away, and
    /// with it the host's word.
    func giveUpOnOld() {
        givingUp?.cancel()
        givingUp = nil
        guard presentedStatus == .offline, !pendingCommands.isEmpty else { return }
        let old = Set(pendingCommands.values.filter(isOld).map(\.conversation))
        for key in newestFirst(pendingCommands.filter { old.contains($0.value.conversation) }) {
            settle(key, .unknown(L10n.t("error.unconfirmed")))
        }
        guard let next = pendingCommands.values.map(\.sentAt).min() else { return }
        givingUp = Task { [weak self, goesAgainFor] in
            try? await Task.sleep(for: .seconds(max(0.01, goesAgainFor - Date().timeIntervalSince(next))))
            guard !Task.isCancelled else { return }
            self?.giveUpOnOld()
        }
    }

    /// Each goes back in front of the draft, so the first one sent goes last.
    private func newestFirst(_ commands: [String: PendingCommand]) -> [String] {
        commands.sorted { $0.value.order > $1.value.order }.map(\.key)
    }

    private func isOld(_ pending: PendingCommand) -> Bool {
        Date().timeIntervalSince(pending.sentAt) >= goesAgainFor
    }

    /// One after the other, so that they arrive in the order they were sent.
    private func ask(_ keys: [String]) {
        let before = asking
        let connection = connectedGeneration
        asking = Task { [weak self] in
            await before?.value
            for key in keys where self?.connectedGeneration == connection { await self?.ask(key) }
        }
    }

    private func ask(_ key: String) async {
        guard connectionStatus == .connected, let pending = pendingCommands[key] else { return }
        if isOld(pending) {
            Task { await askWhetherItCame(key, pending) }
            return
        }
        pendingCommands[key]?.timeout?.cancel()
        pendingCommands[key]?.timeout = Task { [weak self] in
            try? await Task.sleep(for: Self.answersWithin)
            guard !Task.isCancelled else { return }
            self?.settle(key, .unknown(L10n.t("error.ackTimeout")))
        }
        let message = ClientMessage.command(key: key, conversation: pending.conversation, command: pending.command)
        if await !connection.send(message), !pending.command.goesAgain {
            settle(key, .notSent(L10n.t("error.sendFailed")))
        }
    }

    private struct Outcome: Decodable {
        let received: Bool
        let error: String?
    }

    private func outcome(of key: String, in conversation: String) async throws -> Outcome {
        try await fetch(
            Outcome.self, method: .conversationsCommandsGet,
            params: ["id": .string(conversation), "key": .string(key)])
    }

    /// Too old to be sent by itself: only asks.
    private func askWhetherItCame(_ key: String, _ pending: PendingCommand) async {
        do {
            let outcome = try await outcome(of: key, in: pending.conversation)
            settle(key, outcome.received ? .duplicate : .failed(outcome.error ?? L10n.t("error.notSentInTime")))
        } catch TransportError.disconnected {
            // Asked with the next connection.
        } catch {
            settle(key, .unknown(L10n.t("error.unconfirmed")))
        }
    }
}

// MARK: - Those given up on

extension AppState {
    /// Messages that came back in doubt: the host knows, also where the conversation is not open or does not show them.
    func askWhatCame(in vm: ConversationViewModel) {
        guard connectionStatus == .connected, vm.sends.hasLost else { return }
        for send in ChatSends.toldLater {
            guard let key = vm.sends[keyPath: send].inDoubt, pendingCommands[key] == nil else { continue }
            Task {
                // Without an answer it stays in doubt until the next connection.
                guard let outcome = try? await outcome(of: key, in: vm.id),
                    // Sent again meanwhile, it is that attempt's to say.
                    vm.sends[keyPath: send].inDoubt == key, pendingCommands[key] == nil
                else { return }
                if outcome.received { return didArrive(send, in: vm) }
                vm.sends[keyPath: send].resolve()
                if vm.sends.saysInDoubt { vm.sends.error = outcome.error ?? L10n.t("error.notSentInTime") }
            }
        }
    }

    /// It arrived after all. Its words leave the composer while they are what was put back, files and quote too; what a
    /// person changed since, or what came back with others, is theirs.
    private func didArrive(_ send: WritableKeyPath<ChatSends, RetryKey>, in vm: ConversationViewModel) {
        let sent = vm.sends[keyPath: send]
        vm.sends[keyPath: send].resolve()
        let tray = draftStore.attachments(for: vm.id)
        let (text, quote) = (draftStore.text(for: vm.id), draftStore.quote(for: vm.id))
        if send == \.message, tray.allSatisfy({ $0.uploadedFile != nil }),
            sent.key(for: OutgoingMessage.signature(text, tray.compactMap(\.uploadedFile), quote)) != nil
        {
            draftStore.clearSubmitted(
                for: vm.id, expectedText: text, submittedAttachmentIds: Set(tray.map(\.id)), quote: quote)
        }
        if vm.sends.saysInDoubt { vm.sends.error = nil }
    }
}

// MARK: - Messages

extension AppState {
    /// Sends a message that leaves its composer, and sees to what becomes of it, whichever chat is open by then: it is on
    /// disk until the host has it, and back in the draft when it does not. `attachments`: its files as they were in the
    /// tray. `onBack` gets the text of the draft it went back to, in the same moment: a key typed next is typed into that.
    func startSending(
        _ message: OutgoingMessage, attachments: [StagedAttachment]? = nil, isNew: Bool = true,
        onBack: (@MainActor (String) -> Void)? = nil
    ) {
        outbox.add(message)
        sendingMessages.insert(message.key)
        if !message.isSlashCommand { draw(message) }
        viewModel(for: message.conversation).sends.messageMode = message.mode
        Task { await send(message, attachments: attachments, isNew: isNew, onBack: onBack) }
    }

    private func send(
        _ message: OutgoingMessage, attachments: [StagedAttachment]?, isNew: Bool,
        onBack: (@MainActor (String) -> Void)?
    ) async {
        let id = message.conversation
        defer { sendingMessages.remove(message.key) }
        let result = await sendCommand(
            conversation: id, command: message.command, key: message.key, sentAt: isNew ? nil : message.sentAt)
        // Let go of meanwhile: this phone was paired with another computer, or none.
        guard outbox.holds(message.key) else { return }
        defer { outbox.remove(message.key) }
        let vm = viewModel(for: id)
        vm.sends.message.settle(
            OutgoingMessage.signature(message.text, message.files, message.quote), key: message.key, result)
        vm.removeSending(key: message.key)
        guard let reason = result.failure else { return }
        let text = draftStore.putBack(
            message, attachments: attachments ?? message.files.map(ComposerDraftStore.staged),
            limits: uploadLimits)
        onBack?(text)
        vm.sends.error = vm.sends.says(reason, of: \.message, key: message.key)
        // Connected again before it was given back.
        askWhatCame(in: vm)
    }

    /// Those the last run of the app, or a reply on a notification, left.
    func sendLeftMessages() {
        for message in outbox.messages where !sendingMessages.contains(message.key) {
            startSending(message, isNew: false)
        }
    }

    /// Not this computer's any more.
    func dropCommands() {
        outbox.clear()
        for key in Array(pendingCommands.keys) { settle(key, .unknown(L10n.t("error.transport.disconnected"))) }
        for vm in viewModels.values { vm.sending = [] }
    }

    private func draw(_ message: OutgoingMessage) {
        let midTurn = message.mode == .prompt ? selfInfo?.midTurn ?? "follow_up" : message.mode.rawValue
        viewModel(for: message.conversation).addSending(
            key: message.key, text: message.question == nil ? message.message : "", files: message.files,
            quote: message.quote, answers: message.answers, midTurn: midTurn)
    }
}
