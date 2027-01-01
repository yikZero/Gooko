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
        guard takesCommands || sentAt != nil else {
            return .notSent(L10n.t("error.notConnected"))
        }
        let result = await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                settle(key, .unknown(L10n.t("error.supersededByRetry")))
                commandCount += 1
                pendingCommands[key] = PendingCommand(
                    continuation: continuation, conversation: id, command: command, sentAt: sentAt ?? Date(),
                    order: commandCount)
                if takesCommands { ask([key]) } else { giveUpOnOld() }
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

    func answered(_ key: String, status: String, error: String?, givenBack: GivenBack? = nil) {
        switch status {
        case "accepted": settle(key, .accepted)
        case "duplicate": settle(key, givenBack.map(CommandAckResult.givenBack) ?? .duplicate)
        case "restarting" where pendingCommands[key].map { $0.command.goesAgain && !isOld($0) } == true:
            // Still the old host (an update holds it before it restarts), and nothing was recorded: asked again shortly.
            Task { [weak self] in
                try? await Task.sleep(for: .seconds(2))
                self?.ask([key])
            }
        default: settle(key, .failed(error ?? L10n.t("error.commandFailed")))
        }
    }

    private func isOnItsWay(_ key: String) -> Bool { pendingCommands[key] != nil || sendingMessages.contains(key) }

    /// Stored in the conversation, they arrived, whatever became of their answers.
    func settleStored(in vm: ConversationViewModel) {
        if vm.sends.hasLost {
            let stored = vm.storedKeys
            for send in ChatSends.toldLater {
                // On its way again, it is that attempt's to say, and the draft is the next message.
                guard let key = vm.sends[keyPath: send].inDoubt, stored.contains(key), !isOnItsWay(key) else {
                    continue
                }
                didArrive(send, in: vm)
            }
        }
        let mine = pendingCommands.filter { $0.value.conversation == vm.id }
        guard !mine.isEmpty else { return }
        for key in vm.storedKeys.intersection(mine.keys) { settle(key, .accepted) }
    }

    /// A host of another version refuses every command without looking whether the one before it took it: for what is on its
    /// way it is as good as none, and one of this version is asked under the same key.
    private var takesCommands: Bool { connectionStatus == .connected && serverCompat == .ok }

    func commandsConnected() {
        guard takesCommands else { return }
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
        guard takesCommands, let pending = pendingCommands[key] else { return }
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
        let givenBack: GivenBack?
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
            let taken = outcome.givenBack.map(CommandAckResult.givenBack) ?? .duplicate
            settle(key, outcome.received ? taken : .failed(outcome.error ?? L10n.t("error.notSentInTime")))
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
            guard let key = vm.sends[keyPath: send].inDoubt, !isOnItsWay(key) else { continue }
            Task {
                // Without an answer it stays in doubt until the next connection.
                guard let outcome = try? await outcome(of: key, in: vm.id),
                    // Sent again meanwhile, it is that attempt's to say.
                    vm.sends[keyPath: send].inDoubt == key, !isOnItsWay(key)
                else { return }
                let givenBack = outcome.givenBack
                if outcome.received, givenBack == nil { return didArrive(send, in: vm) }
                // The draft here has the only words there are. Another device may have emptied its own since these were
                // put back.
                if givenBack != .taken, draftHolds(send, in: vm) {
                    draftStore.renew(for: vm.id)
                    if givenBack != nil { dismissUnsent([key], conversation: vm.id) }
                }
                vm.sends[keyPath: send].resolve()
                guard vm.sends.saysInDoubt else { return }
                guard givenBack != nil else { return vm.sends.error = outcome.error ?? L10n.t("error.notSentInTime") }
                // With the words gone from the draft it is not wanted any more, here either.
                let isWanted = send != \.message || draftStore.hasDraft(for: vm.id)
                vm.sends.error = isWanted ? L10n.t("composer.givenBack") : nil
            }
        }
    }

    /// Whether the draft is still exactly what was put back, files and quote too. What a person changed since, or what came
    /// back with others, is theirs.
    private func draftHolds(_ send: WritableKeyPath<ChatSends, RetryKey>, in vm: ConversationViewModel) -> Bool {
        let tray = draftStore.attachments(for: vm.id)
        let (text, quote) = (draftStore.text(for: vm.id), draftStore.quote(for: vm.id))
        let draft = OutgoingMessage.signature(text, tray.compactMap(\.uploadedFile), quote)
        return send == \.message && tray.allSatisfy { $0.uploadedFile != nil }
            && vm.sends[keyPath: send].key(for: draft) != nil
    }

    /// It is in the conversation after all, or about to be: only then do its words leave the composer.
    private func didArrive(_ send: WritableKeyPath<ChatSends, RetryKey>, in vm: ConversationViewModel) {
        if draftHolds(send, in: vm) {
            draftStore.clearSubmitted(
                for: vm.id, expectedText: draftStore.text(for: vm.id),
                submittedAttachmentIds: Set(draftStore.attachments(for: vm.id).map(\.id)),
                quote: draftStore.quote(for: vm.id), arrived: true)
        }
        vm.sends[keyPath: send].resolve()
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
        // One that was given back is in the draft of who took it: put back from here too, it would be there twice. Sent
        // again by its person it is not, as that emptied the draft.
        let givenBack = message.again == true ? result.givenBack : nil
        guard let reason = givenBack != nil ? L10n.t("composer.givenBack") : result.failure else { return }
        let text = draftStore.putBack(
            message, attachments: attachments ?? message.files.map(ComposerDraftStore.staged),
            limits: uploadLimits)
        onBack?(text)
        vm.sends.error = vm.sends.says(reason, of: \.message, key: message.key)
        let here = Set(draftStore.attachments(for: id).compactMap(\.uploadedFile?.id))
        if givenBack == .unsent, message.files.allSatisfy({ here.contains($0.id) }) {
            // No device has to show it as unsent any more: all of it is in the draft here.
            draftStore.renew(for: id)
            dismissUnsent([message.key], conversation: id)
        }
        // Connected again before it was back in the draft.
        sendingMessages.remove(message.key)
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
