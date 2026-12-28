import Foundation

extension AppState {
    /// A chat's page came on screen, and follows its conversation. The first time it opens at `seq`, which this returns to
    /// go to, or else at the newest message. The page lives on while the other tab is open, so it comes back (`isBack`)
    /// with the reader's place in it: an older part stays if this page `wasInOlderPart` when it left the screen, and not
    /// when the other tab's page of this conversation went there meanwhile.
    func openChat(_ id: String, at seq: Int?, isBack: Bool, wasInOlderPart: Bool) -> Int? {
        if isBack ? !wasInOlderPart : seq == nil { exitAnchorMode(conversation: id) }
        subscribe(conversation: id)
        return isBack ? nil : seq
    }

    /// Gets the message at `seq` into the conversation's list, from the host unless it is there. Returns what to tell the
    /// person when it could not.
    func reach(seq: Int, conversation id: String) async -> String? {
        let vm = viewModel(for: id)
        // Opened just now, the connection may be a moment away, and so may the messages kept on this phone.
        let deadline = ContinuousClock.now + .seconds(2)
        while !vm.covers(seq), connectionStatus == .connecting || (connectionStatus != .connected && !vm.loaded),
            ContinuousClock.now < deadline, !Task.isCancelled
        {
            try? await Task.sleep(for: .milliseconds(50))
        }
        if vm.covers(seq) { return nil }
        do {
            try await loadHistoryAround(conversation: id, seq: seq)
            return nil
        } catch {
            return error.textUnlessCancelled
        }
    }
}
