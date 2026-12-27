import Foundation

extension AppState {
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
