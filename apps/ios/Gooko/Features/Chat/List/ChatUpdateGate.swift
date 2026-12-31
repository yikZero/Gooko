/// One update of the chat list at a time, from building its rows until their commit is over (`ChatHistoryController`).
///
/// A commit gives UIKit the difference between the rows on screen and the new ones, and UIKit stops the app when that is
/// not what changed. On the way there it ends flings and animations, and UIKit says so in the same call, which can ask for
/// an update. So whoever asks, and whenever: while one is under way it is noted, and one more follows.
@MainActor
final class ChatUpdateGate {
    private(set) var isUpdating = false
    private var asked = false
    private var waiters: [CheckedContinuation<Void, Never>] = []

    /// Whether an update can begin. If not, the one under way is followed by another.
    func begin() -> Bool {
        if isUpdating {
            asked = true
            return false
        }
        isUpdating = true
        return true
    }

    /// The update is over, its commit included. `next` begins another one if it was asked for meanwhile, or `again`: what
    /// went in is not all there is.
    func end(again: Bool, next: () -> Void) {
        isUpdating = false
        if asked || again {
            asked = false
            next()
        }
        guard !isUpdating else { return }
        let done = waiters
        waiters = []
        for waiter in done { waiter.resume() }
    }

    /// What the update under way was worked out from has changed: another follows.
    func askAgain() { asked = true }

    /// Resolves once no update is under way.
    func idle() async {
        while true {
            // Observation reaches `scheduleUpdate` through a main-actor task: let a change just made get there first.
            for _ in 0..<4 { await Task.yield() }
            if !isUpdating { return }
            await withCheckedContinuation { waiters.append($0) }
        }
    }
}
